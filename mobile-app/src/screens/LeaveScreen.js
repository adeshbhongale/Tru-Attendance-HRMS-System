import AsyncStorage from '@react-native-async-storage/async-storage';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, Clock, Filter, Info, Plus, RotateCcw, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import api from '../api/axios';
// import { useSidebar } from '../context/SidebarContext'; // SIDEBAR COMMENTED OUT
import HRModuleFooter from '../components/HRModuleFooter';

const STATUS_FILTERS = ['All', 'Pending', 'Approved', 'Rejected', 'Cancelled'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const getMaxAllowedDate = (maxAdvanceDays) => {
  const days = Number(maxAdvanceDays);
  if (!days || days <= 0) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + (days - 1));
  return d;
};

const isDateWithinAdvanceLimit = (date, maxAdvanceDays) => {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) return false;
  const maxDate = getMaxAllowedDate(maxAdvanceDays);
  if (!maxDate) return true;
  const check = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return check <= maxDate;
};

const isDateAllowedByPolicy = (date, allowedDays) => {
  if (!date || !(date instanceof Date) || isNaN(date.getTime())) return false;
  const valid = Array.isArray(allowedDays) ? allowedDays.filter(d => d && d !== 'All') : [];
  if (valid.length === 0 || valid.length >= 7) return true;
  const dayName = DAY_NAMES[date.getDay()];
  return valid.some(d => String(d).trim().toLowerCase() === dayName.toLowerCase());
};

const getNextAllowedDate = (baseDate, allowedDays, maxAdvanceDays, allowSameDay = true) => {
  const start = baseDate instanceof Date && !isNaN(baseDate.getTime()) ? new Date(baseDate) : new Date();
  start.setHours(0, 0, 0, 0);
  if (allowSameDay === false) {
    const today0 = new Date();
    today0.setHours(0, 0, 0, 0);
    if (start <= today0) {
      start.setDate(today0.getDate() + 1);
    }
  }
  const valid = Array.isArray(allowedDays) ? allowedDays.filter(d => d && d !== 'All') : [];
  const maxLimit = Number(maxAdvanceDays) > 0 ? Number(maxAdvanceDays) : 14;
  if (valid.length === 0 || valid.length >= 7) return start;
  const cursor = new Date(start);
  for (let i = 0; i < maxLimit; i++) {
    if (isDateAllowedByPolicy(cursor, valid) && isDateWithinAdvanceLimit(cursor, maxAdvanceDays)) {
      return cursor;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return start;
};

// ── Inline styles for ALL Modal content (Android Modal creates a separate React root
//    outside NavigationContainer; NativeWind className causes context crash there) ──
const ms = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 32, borderTopRightRadius: 32, padding: 24, paddingBottom: 48 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { fontSize: 20, fontWeight: 'bold', color: '#0f172a' },
  closeBtn: { backgroundColor: '#f1f5f9', padding: 8, borderRadius: 999 },
  filterItem: { paddingVertical: 14, paddingHorizontal: 20, borderRadius: 18, marginBottom: 8, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  filterItemActive: { backgroundColor: '#eef2ff', borderWidth: 1, borderColor: '#e0e7ff' },
  filterItemIdle: { backgroundColor: '#f8fafc', borderWidth: 1, borderColor: 'transparent' },
  filterText: { fontWeight: 'bold' },
  filterTextActive: { color: '#4f46e5' },
  filterTextIdle: { color: '#475569' },
  filterDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#4f46e5' },
  // Apply Leave Modal
  handle: { width: 48, height: 4, backgroundColor: '#e2e8f0', borderRadius: 2, alignSelf: 'center', marginBottom: 24 },
  label: { fontSize: 10, fontWeight: 'bold', color: '#94a3b8', letterSpacing: 2, marginBottom: 10, marginLeft: 2 },
  typeBtn: { flex: 1, paddingVertical: 16, borderRadius: 18, alignItems: 'center', borderWidth: 1 },
  typeBtnActive: { backgroundColor: '#4f46e5', borderColor: '#4f46e5' },
  typeBtnIdle: { backgroundColor: '#fff', borderColor: '#e2e8f0' },
  typeBtnText: { fontSize: 10, fontWeight: 'bold' },
  typeBtnTextAct: { color: '#fff' },
  typeBtnTextIdle: { color: '#64748b' },
  dateBtn: { backgroundColor: '#f8fafc', borderRadius: 18, paddingHorizontal: 16, height: 56, justifyContent: 'center', borderWidth: 1, borderColor: '#e2e8f0' },
  dateBtnText: { color: '#1e293b', fontWeight: 'bold' },
  reasonBox: { backgroundColor: '#f8fafc', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14, marginBottom: 28, borderWidth: 1, borderColor: '#e2e8f0' },
  submitBtn: { backgroundColor: '#4f46e5', height: 64, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  submitText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  durationBadge: { backgroundColor: '#eef2ff', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, marginTop: 8 },
  durationText: { fontSize: 10, fontWeight: 'bold', color: '#4f46e5' },
});

const LeaveScreen = ({ navigation, route }) => {
  // const { openSidebar } = useSidebar(); // SIDEBAR COMMENTED OUT
  const [toast, setToast] = useState({ show: false, message: '', type: 'success' });
  const [leaves, setLeaves] = useState([]);
  const [filteredLeaves, setFilteredLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [detailLeave, setDetailLeave] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState('All');
  const [quotas, setQuotas] = useState([]);
  const [selectedQuota, setSelectedQuota] = useState(null);
  const [balance, setBalance] = useState({ used: 0, limit: 0, pending: 0, remaining: 0 });
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [visibleLeaves, setVisibleLeaves] = useState(5);
  const [historyDateFilter, setHistoryDateFilter] = useState(null);
  const [showHistoryDatePicker, setShowHistoryDatePicker] = useState(false);
  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);
  const [calendarViewDate, setCalendarViewDate] = useState(new Date());
  const [shift, setShift] = useState(null);
  const [approverName, setApproverName] = useState('');
  const [form, setForm] = useState({
    id: null,
    leaveType: '',
    startDate: new Date(),
    endDate: new Date(),
    duration: 'Full Day',
    session: 'Session 1',
    startTime: '09:30',
    endTime: '14:00',
    reason: '',
  });

  const resolveApproverFromObj = (u) => {
    if (!u) return '';
    if (typeof u.reportsTo === 'object' && u.reportsTo) {
      const n = u.reportsTo.fullName || u.reportsTo.name;
      if (n) return n;
    }
    if (typeof u.reportsTo === 'string' && u.reportsTo.trim() && !/^[0-9a-fA-F]{24}$/.test(u.reportsTo.trim())) {
      return u.reportsTo.trim();
    }
    if (u.reportingManager && typeof u.reportingManager === 'string') return u.reportingManager;
    if (u.reportsToName && typeof u.reportsToName === 'string') return u.reportsToName;
    if (typeof u.approver === 'object' && u.approver) {
      const n = u.approver.fullName || u.approver.name;
      if (n) return n;
    }
    if (u.approverName && typeof u.approverName === 'string') return u.approverName;
    if (u.managerName && typeof u.managerName === 'string') return u.managerName;
    return '';
  };

  const getSessionTimes = (sess, activeShift) => {
    const s = activeShift || shift;
    if (sess === 'Session 2') {
      return {
        startTime: s?.secondSession?.startTime || '14:00',
        endTime: s?.secondSession?.endTime || s?.endTime || '18:00'
      };
    }
    return {
      startTime: s?.firstSession?.startTime || s?.startTime || '09:30',
      endTime: s?.firstSession?.endTime || '14:00'
    };
  };

  const to12Hour = (time24) => {
    if (!time24 || time24 === 'NA' || time24 === 'NA:NA') return '--:--';
    if (time24.includes('AM') || time24.includes('PM')) return time24;
    const parts = time24.split(':');
    if (parts.length < 2) return '--:--';
    const hours = parseInt(parts[0], 10);
    const minutes = parts[1];
    if (isNaN(hours)) return '--:--';
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const h = hours % 12 || 12;
    return `${h}:${minutes} ${ampm}`;
  };

  const parseTimeToDate = (timeStr) => {
    if (!timeStr || timeStr === 'NA' || !timeStr.includes(':')) return new Date();
    const [hours, minutes] = timeStr.split(':');
    const d = new Date();
    d.setHours(parseInt(hours, 10), parseInt(minutes, 10), 0, 0);
    return d;
  };

  useEffect(() => {
    // Read from local AsyncStorage user profile without requiring any database call
    const loadCachedApprover = async () => {
      try {
        const userStr = await AsyncStorage.getItem('user');
        if (userStr) {
          const u = JSON.parse(userStr);
          const cachedName = resolveApproverFromObj(u);
          if (cachedName) setApproverName(cachedName);
        }
      } catch (_) {}
    };
    loadCachedApprover();
    fetchLeaves();
    const unsubscribe = navigation?.addListener ? navigation.addListener('focus', () => {
      loadCachedApprover();
      fetchLeaves();
    }) : undefined;
    return unsubscribe;
  }, [navigation]);

  useEffect(() => {
    if (filter === 'All') {
      setFilteredLeaves(leaves);
    } else {
      setFilteredLeaves(leaves.filter(l => l.status === filter));
    }
  }, [filter, leaves]);

  const targetLeaveId = route?.params?.leaveId;
  const targetTimestamp = route?.params?.timestamp;

  useEffect(() => {
    if (!targetLeaveId || leaves.length === 0) return;
    const matched = leaves.find((l) => String(l._id) === String(targetLeaveId));
    if (matched) {
      if (filter !== 'All' && filter !== matched.status) {
        setFilter('All');
      }
      if (historyDateFilter) {
        setHistoryDateFilter(null);
      }
      const idx = leaves
        .slice()
        .sort((a, b) => new Date(b.startDate) - new Date(a.startDate))
        .findIndex((l) => String(l._id) === String(targetLeaveId));
      if (idx >= visibleLeaves) {
        setVisibleLeaves(idx + 3);
      }
      setDetailLeave(matched);
      navigation.setParams?.({ leaveId: undefined });
    }
  }, [targetLeaveId, targetTimestamp, leaves]);

  const fetchLeaves = async () => {
    try {
      setLoading(true);
      const res = await api.get('/leaves/my-leaves');
      const data = res.data.data || [];
      const fetchedQuotas = (res.data.quotas || []).filter(q => !q.ineligible && (q.hasLimit === false || q.limit > 0)).sort((a, b) => (a.sequenceOrder || 999) - (b.sequenceOrder || 999));
      setLeaves(data);
      setFilteredLeaves(data);
      setQuotas(fetchedQuotas);
      if (res.data.approverName || res.data.reportingManager) {
        const liveName = res.data.approverName || res.data.reportingManager;
        setApproverName(liveName);
        AsyncStorage.getItem('user').then(uStr => {
          if (uStr) {
            const u = JSON.parse(uStr);
            if (u) {
              u.reportingManager = liveName;
              u.approverName = liveName;
              AsyncStorage.setItem('user', JSON.stringify(u)).catch(() => {});
            }
          }
        }).catch(() => {});
      } else if (res.data.user) {
        const nameFromApi = resolveApproverFromObj(res.data.user);
        if (nameFromApi) setApproverName(nameFromApi);
      }
      if (res.data.shift) {
        setShift(res.data.shift);
      }

      // Update balance based on current selection or first available
      const current = (modalVisible && form.leaveType ? fetchedQuotas.find(q => q.name === form.leaveType) : null) || fetchedQuotas[0];
      if (current && !modalVisible) {
        setForm(prev => ({ ...prev, leaveType: current.name }));
      }
      if (current) {
        setSelectedQuota(current);
        setBalance({
          used: current.used,
          limit: current.hasLimit === false ? 'No Limit' : current.limit,
          pending: current.pending || 0,
          remaining: current.hasLimit === false ? 'No Limit' : current.balance
        });
      }
    } catch (err) {
      setToast({ show: true, message: 'Could not load your leave records.', type: 'error' });
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
    } finally {
      setLoading(false);
    }
  };

  const showApplyPopup = (title, message) => {
    Alert.alert(title, message, [{ text: 'OK' }]);
  };

  const handleApply = async () => {
    if (!form.reason.trim()) {
      showApplyPopup('Reason Required', 'Please enter a reason for your leave.');
      return;
    }
    const finalEndDate = (form.duration === 'Multiple Days') ? form.endDate : form.startDate;
    // ── Past & range date checks using local YYYY-MM-DD strings (avoids Android Hermes en-CA / UTC bugs blocking today) ──
    const todayStr = formatLocalDate(new Date());
    const selStartStr = formatLocalDate(form.startDate);
    const selEndStr = formatLocalDate(finalEndDate);
    if (form.duration === 'Multiple Days' && selEndStr < selStartStr) {
      showApplyPopup('Invalid Date Range', 'End date must be on or after the start date.');
      return;
    }

    // Duration rules enforcement (Half Day, Full Day, Multiple Days)
    if (selectedQuota) {
      const allowed = selectedQuota.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'];
      const allowHalf = selectedQuota.allowHalfDay !== false && allowed.includes('Half Day');
      const allowFull = selectedQuota.allowFullDay !== false && allowed.includes('Full Day');
      const allowMulti = selectedQuota.allowMultipleDays !== false && allowed.includes('Multiple Days');

      if (form.duration === 'Half Day' && !allowHalf) {
        showApplyPopup('Duration Not Allowed', `${form.leaveType} does not allow Half Day applications.`);
        return;
      }
      if (form.duration === 'Multiple Days' && !allowMulti) {
        showApplyPopup('Duration Not Allowed', `${form.leaveType} does not allow Multiple Days applications.`);
        return;
      }
      if (form.duration === 'Full Day' && !allowFull) {
        showApplyPopup('Duration Not Allowed', `${form.leaveType} does not allow single Full Day applications.`);
        return;
      }
    }

    const validAllowedDays = Array.isArray(selectedQuota?.allowedDays) ? selectedQuota.allowedDays.filter(d => d && d !== 'All') : [];
    if (validAllowedDays.length > 0 && validAllowedDays.length < 7) {
      const cur = new Date(form.startDate.getFullYear(), form.startDate.getMonth(), form.startDate.getDate());
      const endCheck = new Date(finalEndDate.getFullYear(), finalEndDate.getMonth(), finalEndDate.getDate());
      while (cur <= endCheck) {
        if (!isDateAllowedByPolicy(cur, validAllowedDays)) {
          showApplyPopup('Day Not Allowed', `${form.leaveType} is only applicable on ${validAllowedDays.join(', ')}.`);
          return;
        }
        cur.setDate(cur.getDate() + 1);
      }
    }

    if (selStartStr < todayStr) {
      showApplyPopup('Invalid Date', 'You cannot apply for leave on past dates.');
      return;
    }

    if (selectedQuota?.allowSameDay === false && selStartStr === todayStr) {
      showApplyPopup('Same-Day Leave Not Allowed', `${form.leaveType} cannot be applied on the same day. Please apply at least 1 day in advance.`);
      return;
    }

    const maxAdvanceDays = Number(selectedQuota?.maxAdvanceDays) || 0;
    if (maxAdvanceDays > 0) {
      const maxDate = getMaxAllowedDate(maxAdvanceDays);
      if (!isDateWithinAdvanceLimit(form.startDate, maxAdvanceDays) || !isDateWithinAdvanceLimit(finalEndDate, maxAdvanceDays)) {
        showApplyPopup(
          'Advance Application Limit',
          `${form.leaveType} can only be applied within ${maxAdvanceDays} day(s) from today (up to ${maxDate.toLocaleDateString()}).`
        );
        return;
      }
    }

    const isUnlimited = selectedQuota?.hasLimit === false;
    const requestedDays = form.duration === 'Half Day'
      ? 0.5
      : form.duration === 'Multiple Days'
        ? (Math.ceil((finalEndDate - form.startDate) / (1000 * 60 * 60 * 24)) + 1)
        : 1;

    if (!isUnlimited && !form.id) {
      const now = new Date();
      const startD = form.startDate instanceof Date ? form.startDate : new Date(form.startDate);
      const startDayMs = new Date(startD.getFullYear(), startD.getMonth(), startD.getDate()).getTime();
      let shouldCheckClientBalance = true;
      if (selectedQuota?.periodStart && selectedQuota?.periodEnd) {
        const pStart = new Date(selectedQuota.periodStart);
        const pEnd = new Date(selectedQuota.periodEnd);
        if (!isNaN(pStart.getTime()) && !isNaN(pEnd.getTime())) {
          shouldCheckClientBalance = startDayMs >= pStart.getTime() && startDayMs <= pEnd.getTime();
        }
      } else {
        const isSameMonth = startD.getFullYear() === now.getFullYear() && startD.getMonth() === now.getMonth();
        const isMonthly = (selectedQuota?.periodType || selectedQuota?.limitType || '').toLowerCase() === 'monthly';
        shouldCheckClientBalance = !isMonthly || isSameMonth;
      }

      if (shouldCheckClientBalance) {
        const remaining = typeof balance.remaining === 'number' ? balance.remaining : Number(balance.remaining);
        if (!isNaN(remaining) && remaining <= 0) {
          showApplyPopup('Leave Limit Reached', `You have already used your ${balance.limit} ${form.leaveType} limit for this ${selectedQuota?.limitType?.toLowerCase() || 'period'}.`);
          return;
        }
        if (!isNaN(remaining) && requestedDays > remaining) {
          showApplyPopup('Insufficient Leave Balance', `${requestedDays} day(s) requested, but only ${remaining} day(s) available (${balance.pending || 0} pending).`);
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      const defaultSessTimes = getSessionTimes('Session 1', shift);
      const payload = {
        leaveType: form.leaveType,
        startDate: formatLocalDate(form.startDate),
        endDate: formatLocalDate(finalEndDate),
        duration: form.duration,
        session: form.duration === 'Half Day' ? (form.session || 'Session 1') : null,
        startTime: form.duration === 'Half Day' ? form.startTime : null,
        endTime: form.duration === 'Half Day' ? form.endTime : null,
        reason: form.reason.trim(),
      };

      const wordCount = payload.reason.split(/\s+/).filter(w => w.length > 0).length;
      if (wordCount > 300) {
        showApplyPopup('Reason Too Long', 'Reason must be within 300 words.');
        setSubmitting(false);
        return;
      }

      let savedLeave = null;
      if (form.id) {
        const res = await api.put(`/leaves/update/${form.id}`, payload);
        savedLeave = res.data?.data || null;
        setToast({ show: true, message: 'Leave request updated successfully!', type: 'success' });
      } else {
        const res = await api.post('/leaves', payload);
        savedLeave = res.data?.data || null;
        setToast({ show: true, message: 'Leave applied successfully!', type: 'success' });
      }
      setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2500);
      setModalVisible(false);
      if (savedLeave && Number(savedLeave.sandwichedDays) > 0) {
        const sDates = Array.isArray(savedLeave.sandwichedDates) && savedLeave.sandwichedDates.length > 0
          ? `\nSandwiched off-day(s): ${savedLeave.sandwichedDates.join(', ')}`
          : '';
        showApplyPopup(
          'Sandwich Leave Applied',
          `Your ${savedLeave.leaveType || form.leaveType} request has been submitted.\n\nTotal leave days counted: ${savedLeave.durationDays} day(s) (includes ${savedLeave.sandwichedDays} sandwich day(s)).${sDates}`
        );
      }
      setForm({
        id: null,
        leaveType: quotas[0]?.name || '',
        startDate: new Date(),
        endDate: new Date(),
        duration: 'Full Day',
        session: 'Session 1',
        startTime: defaultSessTimes.startTime,
        endTime: defaultSessTimes.endTime,
        reason: ''
      });
      fetchLeaves();
    } catch (err) {
      const errData = err.response?.data || {};
      const errMsg = errData.message || 'Could not save your leave request.';
      const popupTitle =
        errData.title ||
        (errData.code === 'SANDWICH_LIMIT_EXCEEDED' || Number(errData.sandwichedDays) > 0
          ? 'Sandwich Leave Limit Exceeded'
          : errData.code === 'HALF_YEAR_LIMIT_EXCEEDED'
            ? 'Half-Quarter Limit Exceeded'
            : errData.code === 'ANNUAL_CAP_EXCEEDED' || errData.code === 'LEAVE_LIMIT_EXCEEDED'
              ? 'Leave Limit Reached'
              : 'Cannot Apply Leave');
      showApplyPopup(popupTitle, errMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = (id) => {
    Alert.alert(
      'Cancel Request',
      'Are you sure you want to cancel this leave request?',
      [
        { text: 'No', style: 'cancel' },
        {
          text: 'Yes, Cancel',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.patch(`/leaves/cancel/${id}`);
              setToast({ show: true, message: 'Request cancelled successfully!', type: 'success' });
              setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
              fetchLeaves();
            } catch (err) {
              setToast({ show: true, message: 'Could not cancel the request.', type: 'error' });
              setTimeout(() => setToast(prev => ({ ...prev, show: false })), 2000);
            }
          }
        }
      ]
    );
  };

  const openApplyModal = () => {
    const q = quotas[0] || selectedQuota || null;
    if (q) {
      setSelectedQuota(q);
      setBalance({
        used: q.used,
        limit: q.hasLimit === false ? 'No Limit' : q.limit,
        pending: q.pending || 0,
        remaining: q.hasLimit === false ? 'No Limit' : q.balance
      });
    }
    const allowed = q?.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'];
    const allowFull = q?.allowFullDay !== false && allowed.includes('Full Day');
    const allowHalf = q?.allowHalfDay !== false && allowed.includes('Half Day');
    const allowMulti = q?.allowMultipleDays !== false && allowed.includes('Multiple Days');
    let defaultDuration = 'Full Day';
    if (!allowFull && allowHalf) defaultDuration = 'Half Day';
    else if (!allowFull && !allowHalf && allowMulti) defaultDuration = 'Multiple Days';

    const defaultSess = 'Session 1';
    const sTimes = getSessionTimes(defaultSess, shift);
    const initialDate = getNextAllowedDate(new Date(), q?.allowedDays, q?.maxAdvanceDays, q?.allowSameDay !== false);

    setForm({
      id: null,
      leaveType: q?.name || '',
      startDate: initialDate,
      endDate: initialDate,
      duration: defaultDuration,
      session: defaultSess,
      startTime: sTimes.startTime,
      endTime: sTimes.endTime,
      reason: ''
    });
    setModalVisible(true);
  };

  const openEditModal = (item) => {
    const sess = item.session || (item.startTime && item.startTime >= '13:00' ? 'Session 2' : 'Session 1');
    const sTimes = getSessionTimes(sess, shift);
    setForm({
      id: item._id,
      leaveType: item.leaveType,
      startDate: new Date(item.startDate),
      endDate: new Date(item.endDate),
      duration: item.duration || 'Full Day',
      session: sess,
      startTime: item.startTime || sTimes.startTime,
      endTime: item.endTime || sTimes.endTime,
      reason: item.reason || '',
    });
    const matchedQuota = quotas.find(q => q.name === item.leaveType);
    if (matchedQuota) {
      setSelectedQuota(matchedQuota);
      setBalance({
        used: matchedQuota.used,
        limit: matchedQuota.hasLimit === false ? 'No Limit' : matchedQuota.limit,
        pending: matchedQuota.pending || 0,
        remaining: matchedQuota.hasLimit === false ? 'No Limit' : matchedQuota.balance
      });
    }
    setModalVisible(true);
  };

  const getStatusStyle = (status) => {
    switch (status) {
      case 'Approved': return { bg: '#ecfdf5', text: '#059669' };
      case 'Rejected': return { bg: '#fff1f2', text: '#e11d48' };
      case 'Cancelled': return { bg: '#f4f4f5', text: '#52525b' };
      default: return { bg: '#fffbeb', text: '#d97706' };
    }
  };

  const formatMonthYear = (date) => {
    if (!date) return '';
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  };

  const formatLocalDate = (date) => {
    if (!date) return '';
    const dt = date instanceof Date ? date : new Date(date);
    if (isNaN(dt.getTime())) return '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  return (
    <View className="flex-1 bg-slate-50">
      <StatusBar barStyle="dark-content" />

      {/* Header */}
      <View className="pt-14 px-6 pb-5 bg-white border-b border-slate-100 flex-row justify-between items-center">
        <View className="flex-row items-center flex-1 mr-2">
          {/* SIDEBAR BUTTON COMMENTED OUT
          <TouchableOpacity
            className="w-10 h-10 rounded-xl bg-slate-50 justify-center items-center border border-slate-100 mr-4"
            onPress={openSidebar}
          >
            <Menu size={20} color="#64748b" />
          </TouchableOpacity>
          */}
          <View className="flex-1">
            <Text className="text-2xl font-extrabold text-slate-900 tracking-tight">Leaves</Text>
            {approverName ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
                <View style={{
                  backgroundColor: '#eef2ff',
                  borderColor: '#e0e7ff',
                  borderWidth: 1,
                  paddingHorizontal: 8,
                  paddingVertical: 2.5,
                  borderRadius: 8,
                  alignSelf: 'flex-start',
                }}>
                  <Text style={{ fontSize: 11, color: '#64748b' }}>
                    Leaves approver: <Text style={{ fontWeight: '700', color: '#4338ca' }}>{approverName}</Text>
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        </View>
        <View className="flex-row items-center gap-3">
          <TouchableOpacity
            onPress={fetchLeaves}
            className="w-10 h-10 rounded-xl bg-slate-50 justify-center items-center border border-slate-100"
          >
            <RotateCcw size={18} color="#64748b" />
          </TouchableOpacity>
          {(selectedQuota?.hasLimit === false || balance.remaining > 0 || quotas.length > 0) && (
            <TouchableOpacity
              className="w-12 h-12 rounded-2xl bg-indigo-600 justify-center items-center"
              onPress={openApplyModal}
              style={{ shadowColor: '#4f46e5', shadowOpacity: 0.3, shadowRadius: 8 }}
            >
              <Plus size={24} color="white" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Balance Banner — dynamic tabs from backend quotas */}
      <View style={{ backgroundColor: '#4f46e5' }}>
        {/* Leave Type Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 8, flexDirection: 'row' }}
        >
          {quotas.map((q) => {
            const isActive = selectedQuota?.name === q.name;
            return (
              <TouchableOpacity
                key={q.name}
                onPress={() => {
                  setSelectedQuota(q);
                  setBalance({
                    used: q.used,
                    limit: q.hasLimit === false ? 'No Limit' : q.limit,
                    pending: q.pending || 0,
                    remaining: q.hasLimit === false ? 'No Limit' : q.balance
                  });
                  const allowSame = q?.allowSameDay !== false;
                  const nextValid = getNextAllowedDate(new Date(), q?.allowedDays, q?.maxAdvanceDays, allowSame);
                  const todayKey = formatLocalDate(new Date());
                  setForm(prev => ({
                    ...prev,
                    leaveType: q.name,
                    startDate: ((allowSame || formatLocalDate(prev.startDate) !== todayKey) && isDateAllowedByPolicy(prev.startDate, q?.allowedDays) && isDateWithinAdvanceLimit(prev.startDate, q?.maxAdvanceDays)) ? prev.startDate : nextValid,
                    endDate: ((allowSame || formatLocalDate(prev.endDate) !== todayKey) && isDateAllowedByPolicy(prev.endDate, q?.allowedDays) && isDateWithinAdvanceLimit(prev.endDate, q?.maxAdvanceDays)) ? prev.endDate : nextValid,
                  }));
                }}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 20,
                  backgroundColor: isActive ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)',
                  borderWidth: 1,
                  borderColor: isActive ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.15)',
                  marginBottom: 4,
                }}
              >
                <Text style={{ color: isActive ? '#fff' : 'rgba(255,255,255,0.65)', fontWeight: 'bold', fontSize: 11 }}>
                  {q.name.replace(' Leave', '')}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Balance Row */}
        <View style={{ paddingHorizontal: 24, paddingVertical: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View>
            <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 14 }}>
              {selectedQuota?.name || '—'} Balance
            </Text>
            <Text style={{ color: 'rgba(255,255,255,0.65)', fontSize: 8, marginTop: 2 }}>
              Balance: {selectedQuota?.hasLimit === false ? 'No Limit' : (selectedQuota?.limit ?? balance.limit ?? 0)}  •  Used: {selectedQuota?.used ?? balance.used ?? 0}  •  Pending: {selectedQuota?.pending ?? balance.pending ?? 0}
              {selectedQuota?.limitType ? `  •  ${selectedQuota.limitType}` : ''}
            </Text>
            <Text style={{ color: 'rgba(255,255,255,0.5)', fontSize: 9, marginTop: 2 }}>
              {selectedQuota?.periodKey ? `Period: ${selectedQuota.periodKey}` : ''}
            </Text>
          </View>
          <View style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)' }}>
            <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 18 }}>
              {selectedQuota?.hasLimit === false ? 'No Limit' : `${selectedQuota?.balance ?? balance.remaining ?? 0} Left`}
            </Text>
          </View>
        </View>
      </View>

      {/* Filters Row */}
      <View className="bg-white px-6 py-4 border-b border-slate-100 flex-row gap-3">
        <TouchableOpacity
          onPress={() => setShowStatusModal(true)}
          className="flex-1 bg-slate-50 h-12 rounded-2xl border border-slate-100 flex-row items-center px-4"
        >
          <Filter size={16} color="#6366f1" />
          <Text className="flex-1 ml-2 text-xs font-bold text-slate-700" numberOfLines={1}>
            {filter === 'All' ? 'STATUS' : filter.toUpperCase()}
          </Text>
          <ChevronDown size={16} color="#94a3b8" />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setShowHistoryDatePicker(true)}
          className="flex-1 bg-slate-50 h-12 rounded-2xl border border-slate-100 flex-row items-center px-4"
        >
          <Calendar size={16} color="#6366f1" />
          <Text className="flex-1 ml-2 text-xs font-bold text-slate-700">
            {historyDateFilter ? formatMonthYear(historyDateFilter) : 'SELECT MONTH'}
          </Text>
          {historyDateFilter && (
            <TouchableOpacity onPress={() => setHistoryDateFilter(null)}>
              <X size={14} color="#94a3b8" />
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </View>

      {/* ─── STATUS FILTER MODAL — ALL INLINE STYLES (no className) ─── */}
      <Modal visible={showStatusModal} transparent animationType="fade">
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setShowStatusModal(false)}
          style={ms.overlay}
        >
          <View style={ms.sheet}>
            <View style={ms.row}>
              <Text style={ms.sheetTitle}>Filter Status</Text>
              <TouchableOpacity onPress={() => setShowStatusModal(false)} style={ms.closeBtn}>
                <X size={20} color="#94a3b8" />
              </TouchableOpacity>
            </View>
            <View style={{ height: 24 }} />
            {STATUS_FILTERS.map(s => (
              <TouchableOpacity
                key={s}
                onPress={() => { setFilter(s); setShowStatusModal(false); }}
                style={[ms.filterItem, filter === s ? ms.filterItemActive : ms.filterItemIdle]}
              >
                <Text style={[ms.filterText, filter === s ? ms.filterTextActive : ms.filterTextIdle]}>
                  {s}
                </Text>
                {filter === s && <View style={ms.filterDot} />}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ─── CUSTOM MONTH/YEAR PICKER MODAL ─── */}
      <Modal visible={showHistoryDatePicker} transparent animationType="fade">
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setShowHistoryDatePicker(false)}
          style={ms.overlay}
        >
          <View style={[ms.sheet, { height: '70%', paddingBottom: 24 }]}>
            <View style={ms.row}>
              <Text style={ms.sheetTitle}>Select Month & Year</Text>
              <TouchableOpacity onPress={() => setShowHistoryDatePicker(false)} style={ms.closeBtn}>
                <X size={20} color="#94a3b8" />
              </TouchableOpacity>
            </View>
            <View style={{ height: 20 }} />
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={[ms.label, { marginBottom: 16 }]}>YEAR</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 32 }}>
                {Array.from({ length: (new Date().getFullYear() + 2) - 2020 }, (_, i) => 2020 + i).reverse().map(y => (
                  <TouchableOpacity
                    key={y}
                    onPress={() => {
                      const base = historyDateFilter || new Date();
                      setHistoryDateFilter(new Date(y, base.getMonth(), 1));
                    }}
                    style={[{ width: '30%', paddingVertical: 14, borderRadius: 16, alignItems: 'center', borderWidth: 1 }, (historyDateFilter?.getFullYear() || new Date().getFullYear()) === y ? ms.typeBtnActive : ms.typeBtnIdle]}
                  >
                    <Text style={[ms.typeBtnText, (historyDateFilter?.getFullYear() || new Date().getFullYear()) === y ? ms.typeBtnTextAct : ms.typeBtnTextIdle]}>{y}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={[ms.label, { marginBottom: 16 }]}>MONTH</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, idx) => (
                  <TouchableOpacity
                    key={m}
                    onPress={() => {
                      const year = historyDateFilter?.getFullYear() || new Date().getFullYear();
                      setHistoryDateFilter(new Date(year, idx, 1));
                      setShowHistoryDatePicker(false);
                    }}
                    style={[{ width: '30%', paddingVertical: 14, borderRadius: 16, alignItems: 'center', borderWidth: 1 }, (historyDateFilter?.getMonth() === idx) ? ms.typeBtnActive : ms.typeBtnIdle]}
                  >
                    <Text style={[ms.typeBtnText, (historyDateFilter?.getMonth() === idx) ? ms.typeBtnTextAct : ms.typeBtnTextIdle]}>{m.toUpperCase()}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ height: 40 }} />
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Leave History List */}
      <ScrollView
        contentContainerStyle={{ padding: 24, paddingBottom: 110 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={fetchLeaves} colors={['#4f46e5']} tintColor="#4f46e5" />}
      >
        <View className="flex-row justify-between items-center mb-5">
          <View className="flex-row items-center">
            <Calendar size={16} color="#94a3b8" />
            <Text className="text-[10px] font-bold text-slate-400 tracking-widest ml-2">
              {filter} RECORDS
            </Text>
          </View>
          <Text className="text-[10px] font-bold text-indigo-600">{filteredLeaves.length} items</Text>
        </View>

        {loading ? (
          <ActivityIndicator color="#4f46e5" size="large" style={{ marginTop: 40 }} />
        ) : (
          leaves
            .filter((l) => {
              const matchesStatus = filter === 'All' || l.status === filter;
              let matchesDate = true;
              if (historyDateFilter) {
                const dStart = new Date(l.startDate || l.createdAt);
                const dCreated = new Date(l.createdAt || l.startDate);
                matchesDate =
                  (dStart.getMonth() === historyDateFilter.getMonth() && dStart.getFullYear() === historyDateFilter.getFullYear()) ||
                  (dCreated.getMonth() === historyDateFilter.getMonth() && dCreated.getFullYear() === historyDateFilter.getFullYear());
              }
              return matchesStatus && matchesDate;
            })
            .sort((a, b) => new Date(b.startDate) - new Date(a.startDate))
            .slice(0, visibleLeaves)
            .map((item) => {
              const statusStyle = getStatusStyle(item.status);
              const date = new Date(item.startDate);
              const isMulti = item.duration === 'Multiple Days' || new Date(item.startDate).toLocaleDateString() !== new Date(item.endDate).toLocaleDateString();
              return (
                <TouchableOpacity
                  key={item._id}
                  activeOpacity={0.88}
                  onPress={() => setDetailLeave(item)}
                  className="bg-white p-5 rounded-2xl border border-slate-100 mb-3"
                >
                  <View className="flex-row justify-between items-start mb-3">
                    <View className="flex-1">
                      <Text className="text-base font-extrabold text-slate-800">{item.leaveType}</Text>
                      <Text className="text-xs font-bold text-slate-600 mt-1">
                        {isMulti
                          ? `${date.toLocaleDateString()} — ${new Date(item.endDate).toLocaleDateString()}`
                          : date.toLocaleDateString()}
                      </Text>
                      <Text className="text-[9px] text-slate-400 font-bold tracking-tight mt-1">
                        Requested on: {new Date(item.createdAt).toLocaleString()}
                      </Text>
                      {item.duration === 'Half Day' && (
                        <View className="flex-row items-center mt-2 bg-indigo-50 px-2 py-1 rounded-md self-start">
                          <Clock size={10} color="#4f46e5" />
                          <Text className="text-[9px] font-bold text-indigo-600 ml-1">
                            HALF DAY: {item.session ? `${item.session} (${to12Hour(item.startTime)} - ${to12Hour(item.endTime)})` : `${to12Hour(item.startTime)} - ${to12Hour(item.endTime)}`}
                          </Text>
                        </View>
                      )}
                    </View>
                    <View style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: statusStyle.bg }}>
                      <Text style={{ fontSize: 9, fontWeight: 'bold', color: statusStyle.text }}>{(item.status || 'Pending').toUpperCase()}</Text>
                    </View>
                  </View>

                  {item.reason && (
                    <Text className="text-xs text-slate-500 mb-3">{item.reason}</Text>
                  )}

                  {(() => {
                    const actorName = item.actionedByName || item.actionedBy?.fullName || item.actionedBy?.name || ((item.status === 'Approved' || item.status === 'Rejected') ? (item.approverId?.fullName || item.approverId?.name) : '');
                    const isRej = item.status === 'Rejected';
                    const isApp = item.status === 'Approved';
                    const decisionNote = isRej ? String(item.rejectionReason || item.adminNote || '').trim() : '';
                    if (!actorName && !decisionNote) return null;
                    return (
                      <View style={{ backgroundColor: isRej ? '#fff1f2' : isApp ? '#ecfdf5' : '#eef2ff', borderColor: isRej ? '#fecdd3' : isApp ? '#a7f3d0' : '#e0e7ff', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12 }}>
                        {actorName ? (
                          <Text style={{ fontSize: 11, fontWeight: '700', color: isRej ? '#be123c' : isApp ? '#047857' : '#4338ca' }}>
                            {isApp ? 'Approved by: ' : isRej ? 'Rejected by: ' : 'Approver: '}{actorName}
                          </Text>
                        ) : null}
                        {decisionNote ? (
                          <Text style={{ fontSize: 11, fontWeight: '600', color: '#e11d48', marginTop: actorName ? 2 : 0 }}>
                            Rejection Reason: {decisionNote}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })()}

                  <View className="flex-row justify-between items-center pt-3 border-t border-slate-50">
                    <View className="bg-slate-50 px-3 py-1 rounded-lg">
                      <Text className="text-[10px] font-bold text-slate-500">
                        {item.duration === 'Half Day' ? '0.5' : (item.durationDays || (Math.ceil((new Date(item.endDate) - date) / (1000 * 60 * 60 * 24)) + 1))} Day(s)
                        {item.duration === 'Multiple Days' ? ' (Multiple)' : ''}
                      </Text>
                    </View>

                    {item.status === 'Pending' && (
                      <View className="flex-row gap-2">
                        <TouchableOpacity
                          onPress={(e) => { e.stopPropagation?.(); handleCancel(item._id); }}
                          className="px-3 py-2 bg-rose-50 rounded-lg border border-rose-100"
                        >
                          <Text className="text-[10px] font-bold text-rose-600">CANCEL</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={(e) => { e.stopPropagation?.(); openEditModal(item); }}
                          className="px-4 py-2 bg-indigo-50 rounded-lg border border-indigo-100"
                        >
                          <Text className="text-[10px] font-bold text-indigo-600">EDIT</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
              );
            })
        )}

        {leaves.filter(l => {
          const matchesStatus = filter === 'All' || l.status === filter;
          let matchesDate = true;
          if (historyDateFilter) {
            const lDate = new Date(l.createdAt);
            matchesDate = lDate.getMonth() === historyDateFilter.getMonth() &&
              lDate.getFullYear() === historyDateFilter.getFullYear();
          }
          return matchesStatus && matchesDate;
        }).length > visibleLeaves && (
            <TouchableOpacity
              onPress={() => setVisibleLeaves(prev => prev + 5)}
              className="mt-4 py-4 bg-white rounded-2xl border border-slate-100 items-center shadow-sm"
            >
              <Text className="text-indigo-600 font-bold text-xs tracking-widest">Load More Records</Text>
            </TouchableOpacity>
          )}

        <View className="mt-6 bg-amber-50 p-4 rounded-2xl border border-amber-100 flex-row">
          <Info size={16} color="#d97706" />
          <Text className="text-[11px] text-amber-700 ml-3 flex-1 font-bold">
            Note: Leave quotas are assigned by the organization. Only approved requests are deducted from your balance.
          </Text>
        </View>
      </ScrollView>

      {/* ─── LEAVE DETAILS MODAL — ALL INLINE STYLES (no className) ─── */}
      <Modal visible={!!detailLeave && !modalVisible} animationType="fade" transparent onRequestClose={() => setDetailLeave(null)}>
        <View style={ms.overlay}>
          <View style={[ms.sheet, { maxHeight: '85%' }]}>
            <View style={ms.handle} />
            <View style={[ms.row, { marginBottom: 16 }]}>
              <Text style={ms.sheetTitle}>Leave Details</Text>
              <TouchableOpacity onPress={() => setDetailLeave(null)} style={ms.closeBtn}>
                <X size={18} color="#94a3b8" />
              </TouchableOpacity>
            </View>
            {detailLeave && (() => {
              const st = getStatusStyle(detailLeave.status);
              const dStart = new Date(detailLeave.startDate);
              const dEnd = new Date(detailLeave.endDate);
              const isMulti = detailLeave.duration === 'Multiple Days' || dStart.toLocaleDateString() !== dEnd.toLocaleDateString();
              const daysCount = detailLeave.duration === 'Half Day'
                ? '0.5'
                : (detailLeave.durationDays || (Math.ceil((dEnd - dStart) / (1000 * 60 * 60 * 24)) + 1));
              const actorName =
                detailLeave.actionedByName ||
                detailLeave.actionedBy?.fullName ||
                detailLeave.actionedBy?.name ||
                detailLeave.approverId?.fullName ||
                detailLeave.approverId?.name ||
                (detailLeave.status === 'Pending' ? approverName : '');
              const rejReason = String(detailLeave.rejectionReason || detailLeave.adminNote || '').trim();
              return (
                <ScrollView showsVerticalScrollIndicator={false}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#f8fafc', padding: 14, borderRadius: 18, borderWidth: 1, borderColor: '#e2e8f0', marginBottom: 16 }}>
                    <View style={{ flex: 1, paddingRight: 10 }}>
                      <Text style={{ fontSize: 17, fontWeight: '800', color: '#0f172a' }}>{detailLeave.leaveType}</Text>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569', marginTop: 3 }}>
                        {isMulti ? `${dStart.toLocaleDateString()} — ${dEnd.toLocaleDateString()}` : dStart.toLocaleDateString()}
                      </Text>
                    </View>
                    <View style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, backgroundColor: st.bg }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: st.text }}>{(detailLeave.status || 'Pending').toUpperCase()}</Text>
                    </View>
                  </View>

                  <View style={{ gap: 12, marginBottom: 16 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#94a3b8', letterSpacing: 1 }}>DURATION</Text>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#1e293b' }}>
                        {detailLeave.duration} ({daysCount} Day{String(daysCount) === '1' ? '' : 's'})
                      </Text>
                    </View>

                    {detailLeave.duration === 'Half Day' && (
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#94a3b8', letterSpacing: 1 }}>SESSION TIME</Text>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#4f46e5' }}>
                          {detailLeave.session ? `${detailLeave.session} (${to12Hour(detailLeave.startTime)} - ${to12Hour(detailLeave.endTime)})` : `${to12Hour(detailLeave.startTime)} - ${to12Hour(detailLeave.endTime)}`}
                        </Text>
                      </View>
                    )}

                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#94a3b8', letterSpacing: 1 }}>APPLIED ON</Text>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>
                        {new Date(detailLeave.createdAt).toLocaleString()}
                      </Text>
                    </View>

                    {actorName ? (
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#94a3b8', letterSpacing: 1 }}>
                          {detailLeave.status === 'Approved' ? 'APPROVED BY' : detailLeave.status === 'Rejected' ? 'REJECTED BY' : 'REPORTING MANAGER'}
                        </Text>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: detailLeave.status === 'Rejected' ? '#be123c' : detailLeave.status === 'Approved' ? '#047857' : '#4f46e5' }}>
                          {actorName}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {detailLeave.reason ? (
                    <View style={{ backgroundColor: '#f8fafc', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#e2e8f0', marginBottom: 14 }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#94a3b8', letterSpacing: 1.2, marginBottom: 6 }}>LEAVE REASON</Text>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#334155', lineHeight: 19 }}>{detailLeave.reason}</Text>
                    </View>
                  ) : null}

                  {detailLeave.status === 'Rejected' && (
                    <View style={{ backgroundColor: '#fff1f2', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#fecdd3', marginBottom: 14 }}>
                      <Text style={{ fontSize: 10, fontWeight: '800', color: '#be123c', letterSpacing: 1.2, marginBottom: 6 }}>REJECTION REASON</Text>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#e11d48', lineHeight: 19 }}>
                        {rejReason || 'No rejection reason provided.'}
                      </Text>
                    </View>
                  )}

                  {detailLeave.status === 'Pending' && (
                    <View style={{ flexDirection: 'row', gap: 12, marginTop: 8 }}>
                      <TouchableOpacity
                        onPress={() => {
                          const targetId = detailLeave._id;
                          setDetailLeave(null);
                          handleCancel(targetId);
                        }}
                        style={{ flex: 1, height: 48, borderRadius: 14, backgroundColor: '#fff1f2', borderWidth: 1, borderColor: '#fecdd3', justifyContent: 'center', alignItems: 'center' }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#e11d48' }}>Cancel Leave</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => {
                          const target = detailLeave;
                          setDetailLeave(null);
                          openEditModal(target);
                        }}
                        style={{ flex: 1, height: 48, borderRadius: 14, backgroundColor: '#eef2ff', borderWidth: 1, borderColor: '#c7d2fe', justifyContent: 'center', alignItems: 'center' }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '800', color: '#4f46e5' }}>Edit Leave</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </ScrollView>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* ─── APPLY LEAVE MODAL — ALL INLINE STYLES (no className) ─── */}
      <Modal visible={modalVisible} animationType="slide" transparent>
        <View style={ms.overlay}>
          <View style={ms.sheet}>
            {/* Handle */}
            <View style={ms.handle} />

            {/* Title Row */}
            <View style={[ms.row, { marginBottom: 4 }]}>
              <Text style={ms.sheetTitle}>New Leave Request</Text>
              <TouchableOpacity onPress={() => setModalVisible(false)} style={ms.closeBtn}>
                <X size={18} color="#94a3b8" />
              </TouchableOpacity>
            </View>

            {approverName ? (
              <View style={{
                backgroundColor: '#eef2ff',
                borderColor: '#e0e7ff',
                borderWidth: 1,
                paddingHorizontal: 10,
                paddingVertical: 3.5,
                borderRadius: 8,
                alignSelf: 'flex-start',
                marginBottom: 8,
              }}>
                <Text style={{ fontSize: 11, color: '#64748b' }}>
                  Leaves approver: <Text style={{ fontWeight: '700', color: '#4338ca' }}>{approverName}</Text>
                </Text>
              </View>
            ) : null}

            {/* Duration badge */}
            <View style={ms.durationBadge}>
              <Text style={ms.durationText}>
                Total Duration: {
                  form.duration === 'Half Day'
                    ? '0.5'
                    : form.duration === 'Multiple Days'
                      ? Math.max(1, Math.ceil((form.endDate - form.startDate) / (1000 * 60 * 60 * 24)) + 1)
                      : '1'
                } Day(s)
              </Text>
            </View>

            <View style={{ height: 20 }} />

            {/* Leave Type Selector */}
            <Text style={ms.label}>SELECT TYPE</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 24 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {quotas.map((q) => (
                  <TouchableOpacity
                    key={q.name}
                    style={[ms.typeBtn, { minWidth: 100 }, form.leaveType === q.name ? ms.typeBtnActive : ms.typeBtnIdle]}
                    onPress={() => {
                      const allowSame = q?.allowSameDay !== false;
                  const nextValid = getNextAllowedDate(new Date(), q?.allowedDays, q?.maxAdvanceDays, allowSame);
                  const todayKey = formatLocalDate(new Date());
                  setForm(prev => ({
                    ...prev,
                    leaveType: q.name,
                    startDate: ((allowSame || formatLocalDate(prev.startDate) !== todayKey) && isDateAllowedByPolicy(prev.startDate, q?.allowedDays) && isDateWithinAdvanceLimit(prev.startDate, q?.maxAdvanceDays)) ? prev.startDate : nextValid,
                    endDate: ((allowSame || formatLocalDate(prev.endDate) !== todayKey) && isDateAllowedByPolicy(prev.endDate, q?.allowedDays) && isDateWithinAdvanceLimit(prev.endDate, q?.maxAdvanceDays)) ? prev.endDate : nextValid,
                  }));
                      setSelectedQuota(q);
                      setBalance({
                        used: q.used,
                        limit: q.hasLimit === false ? 'No Limit' : q.limit,
                        pending: q.pending || 0,
                        remaining: q.hasLimit === false ? 'No Limit' : Math.max(0, (q.balance || 0) - (q.pending || 0))
                      });
                    }}
                  >
                    <Text style={[ms.typeBtnText, form.leaveType === q.name ? ms.typeBtnTextAct : ms.typeBtnTextIdle]}>
                      {q.name.replace(' Leave', '')}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>

            {/* Duration Type Selector */}
            <Text style={ms.label}>DURATION</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 24 }}>
              {['Full Day', 'Half Day', 'Multiple Days'].filter(d => {
                const allowed = selectedQuota?.allowedDurations || ['Full Day', 'Half Day', 'Multiple Days'];
                const allowHalf = selectedQuota?.allowHalfDay !== false && allowed.includes('Half Day');
                const allowFull = selectedQuota?.allowFullDay !== false && allowed.includes('Full Day');
                const allowMulti = selectedQuota?.allowMultipleDays !== false && allowed.includes('Multiple Days');
                if (d === 'Half Day') return allowHalf;
                if (d === 'Full Day') return allowFull;
                if (d === 'Multiple Days') return allowMulti;
                return true;
              }).map((d) => (
                <TouchableOpacity
                  key={d}
                  style={[ms.typeBtn, form.duration === d ? ms.typeBtnActive : ms.typeBtnIdle]}
                  onPress={() => setForm(prev => {
                    const sess = prev.session || 'Session 1';
                    const sTimes = getSessionTimes(sess, shift);
                    return {
                      ...prev,
                      duration: d,
                      session: d === 'Half Day' ? sess : null,
                      startTime: d === 'Half Day' ? sTimes.startTime : null,
                      endTime: d === 'Half Day' ? sTimes.endTime : null,
                      endDate: (d === 'Half Day' || d === 'Full Day') ? prev.startDate : prev.endDate
                    };
                  })}
                >
                  <Text style={[ms.typeBtnText, form.duration === d ? ms.typeBtnTextAct : ms.typeBtnTextIdle]}>
                    {d.toUpperCase()}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Date Pickers */}
            <View style={{ flexDirection: 'row', gap: 12, marginBottom: 20 }}>
              <View style={{ flex: 1 }}>
                <Text style={ms.label}>{form.duration === 'Multiple Days' ? 'START DATE' : 'DATE'}</Text>
                {(() => {
                  const ad = Array.isArray(selectedQuota?.allowedDays) ? selectedQuota.allowedDays.filter(d => d && d !== 'All') : [];
                  const maxAdv = Number(selectedQuota?.maxAdvanceDays) || 0;
                  const parts = [];
                  if (selectedQuota?.sandwichRule) parts.push('Sandwich rule applies');
                  if (selectedQuota?.allowSameDay === false) parts.push('No same-day apply');
                  if (ad.length > 0 && ad.length < 7) parts.push(`Only on ${ad.join(', ')}`);
                  if (maxAdv > 0) parts.push(`Max ${maxAdv} days window`);
                  if (parts.length > 0) {
                    return (
                      <View style={{ backgroundColor: '#eef2ff', borderColor: '#c7d2fe', borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 10 }}>
                        <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#4f46e5' }}>
                          Policy Rule: {parts.join(' • ')}
                        </Text>
                      </View>
                    );
                  }
                  return null;
                })()}
                <TouchableOpacity
                  onPress={() => {
                    const base = form.startDate instanceof Date && !isNaN(form.startDate) ? form.startDate : new Date();
                    setCalendarViewDate(new Date(base.getFullYear(), base.getMonth(), 1));
                    setShowStartPicker(true);
                  }}
                  style={ms.dateBtn}
                >
                  <Text style={ms.dateBtnText}>{form.startDate.toLocaleDateString()}</Text>
                </TouchableOpacity>
              </View>
              {form.duration === 'Multiple Days' && (
                <View style={{ flex: 1 }}>
                  <Text style={ms.label}>END DATE</Text>
                  <TouchableOpacity
                    onPress={() => {
                      const base = form.endDate instanceof Date && !isNaN(form.endDate) ? form.endDate : new Date();
                      setCalendarViewDate(new Date(base.getFullYear(), base.getMonth(), 1));
                      setShowEndPicker(true);
                    }}
                    style={ms.dateBtn}
                  >
                    <Text style={ms.dateBtnText}>{form.endDate.toLocaleDateString()}</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>

            {/* Same-Day Leave Notice (shown ONLY for unpaid leaves applied for today) */}
            {formatLocalDate(form.startDate) === formatLocalDate(new Date()) && !selectedQuota?.isPaid && (
              <View style={{ backgroundColor: '#fffbeb', borderColor: '#fde68a', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 16 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: '#92400e', lineHeight: 16 }}>
                  Same-Day Leave: You are applying for today. Your Reporting Manager will choose the payroll rule (1× or 1.25×) while approving.
                </Text>
              </View>
            )}

            {/* Shift Session Selector for Half Day (Company Defined) */}
            {form.duration === 'Half Day' && (() => {
              const s1 = getSessionTimes('Session 1', shift);
              const s2 = getSessionTimes('Session 2', shift);
              const isS1 = (form.session || 'Session 1') === 'Session 1';
              const isS2 = form.session === 'Session 2';

              return (
                <View style={{ marginBottom: 20 }}>
                  <Text style={ms.label}>SELECT SESSION <Text style={{ color: '#f43f5e' }}>*</Text></Text>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    {/* Session 1 Card */}
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => {
                        setForm(prev => ({
                          ...prev,
                          session: 'Session 1',
                          startTime: s1.startTime,
                          endTime: s1.endTime
                        }));
                      }}
                      style={{
                        flex: 1,
                        padding: 12,
                        borderRadius: 14,
                        borderWidth: 2,
                        borderColor: isS1 ? '#6366f1' : '#e2e8f0',
                        backgroundColor: isS1 ? '#f5f3ff' : '#f8fafc',
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: isS1 ? '#4f46e5' : '#334155' }}>
                          1st Session
                        </Text>
                        <View style={{
                          width: 16,
                          height: 16,
                          borderRadius: 8,
                          borderWidth: 2,
                          borderColor: isS1 ? '#6366f1' : '#cbd5e1',
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: isS1 ? '#6366f1' : 'transparent'
                        }}>
                          {isS1 && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' }} />}
                        </View>
                      </View>
                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>
                        {to12Hour(s1.startTime)} - {to12Hour(s1.endTime)}
                      </Text>
                      <Text style={{ fontSize: 9, fontWeight: '700', color: isS1 ? '#7c3aed' : '#94a3b8', marginTop: 4 }}>
                        First Half
                      </Text>
                    </TouchableOpacity>

                    {/* Session 2 Card */}
                    <TouchableOpacity
                      activeOpacity={0.8}
                      onPress={() => {
                        setForm(prev => ({
                          ...prev,
                          session: 'Session 2',
                          startTime: s2.startTime,
                          endTime: s2.endTime
                        }));
                      }}
                      style={{
                        flex: 1,
                        padding: 12,
                        borderRadius: 14,
                        borderWidth: 2,
                        borderColor: isS2 ? '#6366f1' : '#e2e8f0',
                        backgroundColor: isS2 ? '#f5f3ff' : '#f8fafc',
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <Text style={{ fontSize: 13, fontWeight: '800', color: isS2 ? '#4f46e5' : '#334155' }}>
                          2nd Session
                        </Text>
                        <View style={{
                          width: 16,
                          height: 16,
                          borderRadius: 8,
                          borderWidth: 2,
                          borderColor: isS2 ? '#6366f1' : '#cbd5e1',
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: isS2 ? '#6366f1' : 'transparent'
                        }}>
                          {isS2 && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' }} />}
                        </View>
                      </View>
                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>
                        {to12Hour(s2.startTime)} - {to12Hour(s2.endTime)}
                      </Text>
                      <Text style={{ fontSize: 9, fontWeight: '700', color: isS2 ? '#7c3aed' : '#94a3b8', marginTop: 4 }}>
                        Second Half
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })()}

            {/* Reason */}
            <Text style={ms.label}>REASON <Text style={{ color: '#f43f5e' }}>*</Text></Text>
            <View style={ms.reasonBox}>
              <TextInput
                placeholder="Reason for leave..."
                value={form.reason}
                onChangeText={(v) => setForm({ ...form, reason: v })}
                multiline
                numberOfLines={4}
                style={{ textAlignVertical: 'top', color: '#1e293b', fontWeight: 'bold', fontSize: 14 }}
                placeholderTextColor="#cbd5e1"
              />
              <Text style={{ position: 'absolute', bottom: 8, right: 12, fontSize: 9, color: form.reason.split(/\s+/).filter(w => w.length > 0).length > 300 ? '#f43f5e' : '#94a3b8', fontWeight: 'bold' }}>
                {form.reason.split(/\s+/).filter(w => w.length > 0).length} / 300 Words
              </Text>
            </View>

            {/* Submit */}
            <TouchableOpacity style={ms.submitBtn} onPress={handleApply} disabled={submitting}>
              {submitting
                ? <ActivityIndicator color="white" />
                : <Text style={ms.submitText}>Submit Request</Text>
              }
            </TouchableOpacity>
          </View>
        </View>

        {/* Date pickers inside Modal — no className used */}
        {/* Custom Calendar Picker inside Modal — shows only allowed days (e.g. Saturdays) when configured */}
        {(showStartPicker || showEndPicker) && (() => {
          const activeQuota = quotas.find(q => q.name === form.leaveType) || selectedQuota;
          const rawAllowedDays = Array.isArray(activeQuota?.allowedDays)
            ? activeQuota.allowedDays.filter(d => d && d !== 'All')
            : [];
          const hasDayRestriction = rawAllowedDays.length > 0 && rawAllowedDays.length < 7;
          const allowedDayIndices = hasDayRestriction
            ? new Set(
                rawAllowedDays
                  .map(d => DAY_NAMES.findIndex(dn => dn.toLowerCase() === String(d).trim().toLowerCase()))
                  .filter(i => i >= 0)
              )
            : null;

          const viewYear = calendarViewDate.getFullYear();
          const viewMonth = calendarViewDate.getMonth();
          const firstDay = new Date(viewYear, viewMonth, 1).getDay();
          const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
          const daysInPrevMonth = new Date(viewYear, viewMonth, 0).getDate();

          const cells = [];
          for (let i = firstDay - 1; i >= 0; i--) {
            cells.push({ day: daysInPrevMonth - i, isCurrentMonth: false });
          }
          for (let d = 1; d <= daysInMonth; d++) {
            cells.push({ day: d, isCurrentMonth: true });
          }
          const remainder = cells.length % 7;
          if (remainder !== 0) {
            for (let d = 1; d <= 7 - remainder; d++) {
              cells.push({ day: d, isCurrentMonth: false });
            }
          }

          const weeks = [];
          for (let i = 0; i < cells.length; i += 7) {
            weeks.push(cells.slice(i, i + 7));
          }

          const activeDate = showEndPicker ? form.endDate : form.startDate;
          const todayStart = new Date();
          todayStart.setHours(0, 0, 0, 0);
          const earliestStart = new Date(todayStart);
          if (activeQuota?.allowSameDay === false) {
            earliestStart.setDate(earliestStart.getDate() + 1);
          }
          const minDate = showEndPicker && form.startDate
            ? new Date(form.startDate.getFullYear(), form.startDate.getMonth(), form.startDate.getDate())
            : earliestStart;
          const maxAdvanceDays = Number(activeQuota?.maxAdvanceDays) || 0;
          const maxDate = getMaxAllowedDate(maxAdvanceDays);

          const activeDayName = activeDate instanceof Date && !isNaN(activeDate)
            ? DAY_NAMES[activeDate.getDay()].slice(0, 3).toUpperCase()
            : '';
          const activeMonthShort = activeDate instanceof Date && !isNaN(activeDate)
            ? MONTH_NAMES[activeDate.getMonth()].slice(0, 3).toUpperCase()
            : '';

          return (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15,23,42,0.6)', justifyContent: 'center', alignItems: 'center', padding: 18, zIndex: 999 }}>
              <View style={{ backgroundColor: '#fff', borderRadius: 28, width: '100%', maxWidth: 370, overflow: 'hidden', borderWidth: 1, borderColor: '#e2e8f0', elevation: 12 }}>
                {/* Calendar Top Banner */}
                <View style={{ backgroundColor: '#4f46e5', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 16 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontSize: 10, fontWeight: 'bold', color: 'rgba(255,255,255,0.75)', letterSpacing: 1.5 }}>
                      {showEndPicker ? 'SELECT END DATE' : 'SELECT LEAVE DATE'}
                    </Text>
                    <TouchableOpacity
                      onPress={() => { setShowStartPicker(false); setShowEndPicker(false); }}
                      style={{ backgroundColor: 'rgba(255,255,255,0.18)', padding: 6, borderRadius: 999 }}
                    >
                      <X size={16} color="#fff" />
                    </TouchableOpacity>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, flexWrap: 'wrap', gap: 6 }}>
                    <Text style={{ fontSize: 20, fontWeight: '800', color: '#fff' }}>
                      {activeDate instanceof Date && !isNaN(activeDate)
                        ? `${activeDayName}, ${activeMonthShort} ${activeDate.getDate()}, ${activeDate.getFullYear()}`
                        : 'Choose a date'}
                    </Text>
                    {(hasDayRestriction || maxAdvanceDays > 0) && (
                      <View style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }}>
                        <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#fff' }}>
                          {[
                            hasDayRestriction ? `${rawAllowedDays.map(d => d.slice(0, 3)).join(', ')} Only` : null,
                            maxAdvanceDays > 0 ? `Max ${maxAdvanceDays}d` : null,
                          ].filter(Boolean).join(' • ')}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>

                <View style={{ padding: 16 }}>
                  {/* Month & Year Navigation Bar */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, backgroundColor: '#f8fafc', padding: 6, borderRadius: 16, borderWidth: 1, borderColor: '#f1f5f9' }}>
                    <TouchableOpacity
                      onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth - 1, 1))}
                      style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#e2e8f0' }}
                    >
                      <ChevronLeft size={16} color="#334155" />
                    </TouchableOpacity>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a', letterSpacing: 0.3 }}>
                      {MONTH_NAMES[viewMonth]} {viewYear}
                    </Text>
                    <TouchableOpacity
                      onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth + 1, 1))}
                      style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: '#fff', justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#e2e8f0' }}
                    >
                      <ChevronRight size={16} color="#334155" />
                    </TouchableOpacity>
                  </View>

                  {/* Weekday Header Row */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: '#f1f5f9' }}>
                    {['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((dLabel, idx) => {
                      const isAllowedCol = !allowedDayIndices || allowedDayIndices.has(idx);
                      return (
                        <View key={dLabel} style={{ width: '14.28%', alignItems: 'center' }}>
                          <View style={{
                            paddingHorizontal: 5,
                            paddingVertical: 2,
                            borderRadius: 6,
                            backgroundColor: allowedDayIndices && isAllowedCol ? '#eef2ff' : 'transparent',
                          }}>
                            <Text style={{
                              fontSize: 10,
                              fontWeight: '800',
                              color: allowedDayIndices
                                ? (isAllowedCol ? '#4f46e5' : '#94a3b8')
                                : (idx === 0 ? '#ef4444' : '#64748b'),
                            }}>
                              {dLabel}
                            </Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>

                  {/* Calendar Grid — All dates shown, non-allowed & past dates look disabled */}
                  {weeks.map((week, wIdx) => (
                    <View key={wIdx} style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                      {week.map((cellObj, cIdx) => {
                        const dayNum = cellObj.day;
                        if (!cellObj.isCurrentMonth) {
                          return (
                            <View
                              key={cIdx}
                              style={{
                                width: '13.4%',
                                height: 40,
                                borderRadius: 12,
                                justifyContent: 'center',
                                alignItems: 'center',
                              }}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '600', color: '#e2e8f0' }}>
                                {dayNum}
                              </Text>
                            </View>
                          );
                        }

                        const cellDate = new Date(viewYear, viewMonth, dayNum);
                        const isAllowedWeekday = !allowedDayIndices || allowedDayIndices.has(cellDate.getDay());
                        const isPast = cellDate < minDate;
                        const isBeyondMax = maxDate ? cellDate > maxDate : false;
                        const isDisabled = isPast || isBeyondMax || !isAllowedWeekday;
                        const isToday =
                          todayStart.getFullYear() === viewYear &&
                          todayStart.getMonth() === viewMonth &&
                          todayStart.getDate() === dayNum;
                        const isSelected = activeDate instanceof Date &&
                          activeDate.getFullYear() === viewYear &&
                          activeDate.getMonth() === viewMonth &&
                          activeDate.getDate() === dayNum;

                        return (
                          <TouchableOpacity
                            key={cIdx}
                            disabled={isDisabled}
                            activeOpacity={0.75}
                            onPress={() => {
                              if (showStartPicker) {
                                setForm(prev => ({
                                  ...prev,
                                  startDate: cellDate,
                                  endDate: prev.duration === 'Multiple Days' ? (prev.endDate < cellDate ? cellDate : prev.endDate) : cellDate
                                }));
                                setShowStartPicker(false);
                              } else {
                                setForm(prev => ({
                                  ...prev,
                                  endDate: cellDate < prev.startDate ? prev.startDate : cellDate
                                }));
                                setShowEndPicker(false);
                              }
                            }}
                            style={{
                              width: '13.4%',
                              height: 40,
                              borderRadius: 12,
                              justifyContent: 'center',
                              alignItems: 'center',
                              backgroundColor: isSelected
                                ? '#4f46e5'
                                : isDisabled
                                  ? '#f8fafc'
                                  : hasDayRestriction
                                    ? '#eef2ff'
                                    : '#ffffff',
                              borderWidth: isSelected ? 0 : 1,
                              borderColor: isSelected
                                ? '#4f46e5'
                                : isDisabled
                                  ? '#f1f5f9'
                                  : hasDayRestriction
                                    ? '#c7d2fe'
                                    : isToday
                                      ? '#4f46e5'
                                      : '#e2e8f0',
                            }}
                          >
                            <Text style={{
                              fontSize: 13,
                              fontWeight: isSelected || !isDisabled ? '800' : '600',
                              color: isSelected
                                ? '#ffffff'
                                : isDisabled
                                  ? '#cbd5e1'
                                  : hasDayRestriction
                                    ? '#4338ca'
                                    : '#1e293b',
                            }}>
                              {dayNum}
                            </Text>
                            {isToday && !isSelected && (
                              <View style={{
                                position: 'absolute',
                                bottom: 4,
                                width: 4,
                                height: 4,
                                borderRadius: 2,
                                backgroundColor: isDisabled ? '#cbd5e1' : '#4f46e5',
                              }} />
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ))}

                  {/* Legend & Footer */}
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#f1f5f9' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#4f46e5' }} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#64748b' }}>Selected</Text>
                      </View>
                      {hasDayRestriction && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                          <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#eef2ff', borderWidth: 1, borderColor: '#c7d2fe' }} />
                          <Text style={{ fontSize: 10, fontWeight: '700', color: '#4f46e5' }}>Allowed</Text>
                        </View>
                      )}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0' }} />
                        <Text style={{ fontSize: 10, fontWeight: '700', color: '#94a3b8' }}>Disabled</Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => { setShowStartPicker(false); setShowEndPicker(false); }}
                      style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10, backgroundColor: '#f1f5f9' }}
                    >
                      <Text style={{ fontSize: 11, fontWeight: '800', color: '#475569' }}>Close</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>
          );
        })()}
        {false && (() => {
          const activeQuota = quotas.find(q => q.name === form.leaveType) || selectedQuota;
          const rawAllowedDays = Array.isArray(activeQuota?.allowedDays)
            ? activeQuota.allowedDays.filter(d => d && d !== 'All')
            : [];
          const hasDayRestriction = rawAllowedDays.length > 0 && rawAllowedDays.length < 7;
          const allowedDayIndices = hasDayRestriction
            ? new Set(
                rawAllowedDays
                  .map(d => DAY_NAMES.findIndex(dn => dn.toLowerCase() === String(d).trim().toLowerCase()))
                  .filter(i => i >= 0)
              )
            : null;

          const viewYear = calendarViewDate.getFullYear();
          const viewMonth = calendarViewDate.getMonth();
          const firstDay = new Date(viewYear, viewMonth, 1).getDay();
          const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

          const cells = [];
          for (let i = 0; i < firstDay; i++) cells.push(null);
          for (let d = 1; d <= daysInMonth; d++) {
            const dObj = new Date(viewYear, viewMonth, d);
            if (allowedDayIndices && !allowedDayIndices.has(dObj.getDay())) {
              cells.push(null);
            } else {
              cells.push(d);
            }
          }
          while (cells.length % 7 !== 0) cells.push(null);

          const rawWeeks = [];
          for (let i = 0; i < cells.length; i += 7) {
            rawWeeks.push(cells.slice(i, i + 7));
          }
          const weeks = rawWeeks.filter(w => w.some(c => c !== null));

          const activeDate = showEndPicker ? form.endDate : form.startDate;
          const todayStart = new Date();
          todayStart.setHours(0, 0, 0, 0);
          const earliestStart = new Date(todayStart);
          if (activeQuota?.allowSameDay === false) {
            earliestStart.setDate(earliestStart.getDate() + 1);
          }
          const minDate = showEndPicker && form.startDate
            ? new Date(form.startDate.getFullYear(), form.startDate.getMonth(), form.startDate.getDate())
            : earliestStart;

          return (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', alignItems: 'center', padding: 20, zIndex: 999 }}>
              <View style={{ backgroundColor: '#fff', borderRadius: 28, padding: 20, width: '100%', maxWidth: 360 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <Text style={{ fontSize: 16, fontWeight: 'bold', color: '#0f172a' }}>
                    {showEndPicker ? 'Select End Date' : 'Select Date'}
                  </Text>
                  <TouchableOpacity
                    onPress={() => { setShowStartPicker(false); setShowEndPicker(false); }}
                    style={{ backgroundColor: '#f1f5f9', padding: 6, borderRadius: 999 }}
                  >
                    <X size={18} color="#64748b" />
                  </TouchableOpacity>
                </View>

                {hasDayRestriction && (
                  <View style={{ backgroundColor: '#eef2ff', borderColor: '#c7d2fe', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 12 }}>
                    <Text style={{ fontSize: 11, fontWeight: 'bold', color: '#4f46e5', textAlign: 'center' }}>
                      Only applicable on: {rawAllowedDays.join(', ')}
                    </Text>
                  </View>
                )}

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, paddingHorizontal: 4 }}>
                  <TouchableOpacity
                    onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth - 1, 1))}
                    style={{ padding: 8, borderRadius: 12, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0' }}
                  >
                    <ChevronLeft size={16} color="#475569" />
                  </TouchableOpacity>
                  <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#1e293b' }}>
                    {MONTH_NAMES[viewMonth]} {viewYear}
                  </Text>
                  <TouchableOpacity
                    onPress={() => setCalendarViewDate(new Date(viewYear, viewMonth + 1, 1))}
                    style={{ padding: 8, borderRadius: 12, backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0' }}
                  >
                    <ChevronRight size={16} color="#475569" />
                  </TouchableOpacity>
                </View>

                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((dLabel, idx) => {
                    const isAllowedCol = !allowedDayIndices || allowedDayIndices.has(idx);
                    return (
                      <View key={dLabel} style={{ width: '14.28%', alignItems: 'center' }}>
                        <Text style={{ fontSize: 10, fontWeight: 'bold', color: isAllowedCol ? (allowedDayIndices ? '#4f46e5' : '#64748b') : '#e2e8f0' }}>
                          {dLabel}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                {weeks.map((week, wIdx) => (
                  <View key={wIdx} style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                    {week.map((dayNum, cIdx) => {
                      if (!dayNum) {
                        return <View key={cIdx} style={{ width: '14.28%', height: 40 }} />;
                      }
                      const cellDate = new Date(viewYear, viewMonth, dayNum);
                      const isDisabled = cellDate < minDate;
                      const isSelected = activeDate instanceof Date &&
                        activeDate.getFullYear() === viewYear &&
                        activeDate.getMonth() === viewMonth &&
                        activeDate.getDate() === dayNum;

                      return (
                        <TouchableOpacity
                          key={cIdx}
                          disabled={isDisabled}
                          onPress={() => {
                            if (showStartPicker) {
                              setForm(prev => ({
                                ...prev,
                                startDate: cellDate,
                                endDate: prev.duration === 'Multiple Days' ? (prev.endDate < cellDate ? cellDate : prev.endDate) : cellDate
                              }));
                              setShowStartPicker(false);
                            } else {
                              setForm(prev => ({
                                ...prev,
                                endDate: cellDate < prev.startDate ? prev.startDate : cellDate
                              }));
                              setShowEndPicker(false);
                            }
                          }}
                          style={{
                            width: '14.28%',
                            height: 40,
                            borderRadius: 12,
                            justifyContent: 'center',
                            alignItems: 'center',
                            backgroundColor: isSelected ? '#4f46e5' : (isDisabled ? 'transparent' : '#f8fafc'),
                            borderWidth: isSelected ? 0 : (isDisabled ? 0 : 1),
                            borderColor: '#e2e8f0',
                          }}
                        >
                          <Text style={{ fontSize: 13, fontWeight: 'bold', color: isSelected ? '#fff' : (isDisabled ? '#cbd5e1' : '#1e293b') }}>
                            {dayNum}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ))}
              </View>
            </View>
          );
        })()}
        {false && showStartPicker && (
          <DateTimePicker
            value={form.startDate}
            mode="date"
            onDismiss={() => setShowStartPicker(false)}
            onValueChange={(e, date) => {
              setShowStartPicker(false);
              if (date) {
                setForm(prev => ({
                  ...prev,
                  startDate: date,
                  endDate: prev.duration === 'Multiple Days' ? (prev.endDate < date ? date : prev.endDate) : date
                }));
              }
            }}
          />
        )}
        {false && showEndPicker && (
          <DateTimePicker
            value={form.endDate}
            mode="date"
            onDismiss={() => setShowEndPicker(false)}
            onValueChange={(e, date) => {
              setShowEndPicker(false);
              if (date) {
                setForm(prev => ({
                  ...prev,
                  endDate: date < prev.startDate ? prev.startDate : date
                }));
              }
            }}
          />
        )}
      </Modal>

      {/* Bottom Toast Notification */}
      {toast.show && (
        <View className={`absolute bottom-24 left-6 right-6 p-4 rounded-2xl shadow-2xl flex-row items-center border ${toast.type === 'success' ? 'bg-emerald-500 border-emerald-400' : 'bg-rose-500 border-rose-400'}`}>
          <Text className="text-white font-bold text-sm text-center flex-1">{toast.message}</Text>
        </View>
      )}

      {/* HR Module Footer */}
      <HRModuleFooter navigation={navigation} currentScreen="leaves" />
    </View>
  );
};

export default LeaveScreen;
