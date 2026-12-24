import DateTimePicker from "@react-native-community/datetimepicker";
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  FileSpreadsheet,
  FileText,
  House as Home,
  Hourglass,
  MapPin,
  Package,
  Receipt,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Truck,
  X,
  XCircle
} from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  Share,
  StatusBar,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from "react-native";
import api from "../../../api/axios";
import GlobalAppFooter from "../../../components/GlobalAppFooter";

// Safe text extractor to guarantee no raw objects are rendered as React children
const safeText = (val, fallback = "") => {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "object") {
    if (val.name) return String(val.name);
    if (val.customerName) return String(val.customerName);
    if (val.label) return String(val.label);
    if (val.title) return String(val.title);
    if (val._id) return String(val._id);
    return fallback;
  }
  return String(val);
};

const MOBILE_PAGE_SIZE = 10;

const CompactKpiCard = ({
  icon: Icon,
  iconColor,
  iconBg,
  iconBorder,
  value,
  valueClass = "text-slate-900",
  label,
  sublabel,
  active = false,
  activeClass = "border-indigo-500 bg-indigo-50/50",
  onPress,
}) => {
  const Container = onPress ? TouchableOpacity : View;
  return (
    <Container
      {...(onPress ? { activeOpacity: 0.8, onPress } : {})}
      style={{ width: "48.5%" }}
      className={`bg-white px-3 py-2.5 rounded-2xl border shadow-2xs flex-row items-center gap-2.5 ${
        active ? activeClass : "border-slate-200"
      }`}
    >
      <View
        className="w-8 h-8 rounded-xl items-center justify-center border shrink-0"
        style={{ backgroundColor: iconBg, borderColor: iconBorder }}
      >
        <Icon size={16} color={iconColor} />
      </View>
      <View className="flex-1 min-w-0">
        <Text className={`text-base font-extrabold tracking-tight ${valueClass}`} numberOfLines={1}>
          {value}
        </Text>
        <Text className="text-[10px] font-bold text-slate-600 mt-0.5" numberOfLines={1}>
          {label}
        </Text>
        {sublabel ? (
          <Text className="text-[9px] font-semibold text-slate-400" numberOfLines={1}>
            {sublabel}
          </Text>
        ) : null}
      </View>
    </Container>
  );
};

// Module configurations for the 5 reports
export const REPORT_MODULES = [
  {
    key: "attendance",
    title: "Attendance Report",
    shortLabel: "Attendance",
    subtitle: "Punches, Work Hours & Break Logs",
    icon: CalendarCheck,
    color: "#2563eb",
    bg: "#eff6ff",
    border: "#bfdbfe",
    badge: "Daily Logs",
    description: "View daily check-in/out timestamps, working hours, outside visits, and break logs."
  },
  {
    key: "leaves",
    title: "Leaves Report",
    shortLabel: "Leaves",
    subtitle: "Leave Balances & Applications",
    icon: CalendarDays,
    color: "#ef4444",
    bg: "#fef2f2",
    border: "#fecaca",
    badge: "Balances & Leaves",
    description: "Track approved, pending, and rejected leave requests with remaining quota balances."
  },
  {
    key: "expense",
    title: "Expense Report",
    shortLabel: "Expense",
    subtitle: "Claims, Allowances & Settlements",
    icon: Receipt,
    color: "#7c3aed",
    bg: "#f5f3ff",
    border: "#ddd6fe",
    badge: "Claims & Status",
    description: "Monitor submitted expense claims, approval queues, disbursement, and settlement amounts."
  },
  {
    key: "visits",
    title: "Customer Visit Report",
    shortLabel: "Customer Visit",
    subtitle: "Client Meetings, GPS & Notes",
    icon: MapPin,
    color: "#059669",
    bg: "#ecfdf5",
    border: "#a7f3d0",
    badge: "Client & Self Visits",
    description: "Audit scheduled customer visits, check-in locations, duration, and meeting outcomes."
  },
  {
    key: "material",
    title: "Material Movement Report",
    shortLabel: "Material",
    subtitle: "My RDCs, Barcodes, DC & Invoice",
    icon: Package,
    color: "#4f46e5",
    bg: "#eef2ff",
    border: "#c7d2fe",
    badge: "Excel & PDF Export",
    description: "View and export your own RDC transactions, barcodes, returns, and DC / Invoice conversions."
  },
];

const PRESET_RANGES = [
  { key: "today", label: "Today" },
  { key: "this_week", label: "This Week" },
  { key: "this_month", label: "This Month" },
  { key: "last_30_days", label: "Last 30 Days" },
  { key: "custom", label: "Custom" },
];

const ReportsScreen = ({ navigation, route }) => {
  // Mode: 'hub' (Global Reports Page) or 'detail' (Specific Report View)
  const rawParamModule = route?.params?.module || null;
  const initialModule = rawParamModule || null;
  const [viewMode, setViewMode] = useState(initialModule ? "detail" : "hub");
  const [activeModule, setActiveModule] = useState(initialModule || "attendance");

  // Synchronize if route params change
  useEffect(() => {
    if (route?.params?.viewMode === "hub") {
      setViewMode("hub");
    } else if (route?.params?.module) {
      setActiveModule(route.params.module);
      setViewMode("detail");
    }
  }, [route?.params?.module, route?.params?.viewMode]);

  // Helper date functions
  const formatDateYYYYMMDD = (d) => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const formatDateDisplay = (dateStr) => {
    if (!dateStr) return "";
    const parts = String(dateStr).split("T")[0].split("-");
    if (parts.length === 3) {
      const d = new Date(parts[0], parts[1] - 1, parts[2]);
      return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    }
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  };

  const format12hrTime = (timeStr) => {
    if (!timeStr || timeStr === "NA") return "--:--";
    try {
      const d = new Date(timeStr);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
      }
    } catch {
      /* ignore format error */
    }
    return String(timeStr);
  };

  const formatDurationHours = (hours) => {
    if (!hours || hours <= 0) return "0m";
    const totalMinutes = Math.round(hours * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  };

  const getFirstDayOfMonth = () => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  };

  // Date filters state
  const [activePreset, setActivePreset] = useState("this_month");
  const [startDateObj, setStartDateObj] = useState(getFirstDayOfMonth());
  const [endDateObj, setEndDateObj] = useState(new Date());

  // Date picker modal states
  const [showDatePickerModal, setShowDatePickerModal] = useState(false);
  const [tempStartDate, setTempStartDate] = useState(getFirstDayOfMonth());
  const [tempEndDate, setTempEndDate] = useState(new Date());
  const [pickerMode, setPickerMode] = useState("start"); // 'start' | 'end'
  const [showNativePicker, setShowNativePicker] = useState(false);

  // Search, Filter & Pagination state
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("All");
  const [currentPage, setCurrentPage] = useState(1);
  const scrollViewRef = useRef(null);

  // Data states (loading is false on Hub — each report loads strictly when clicked)
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [attendanceData, setAttendanceData] = useState([]);
  const [leavesData, setLeavesData] = useState([]);
  const [leaveQuotas, setLeaveQuotas] = useState([]);
  const [expenseData, setExpenseData] = useState([]);
  const [visitsData, setVisitsData] = useState([]);
  const [materialData, setMaterialData] = useState([]);
  const [materialReportMode, setMaterialReportMode] = useState("rdc_only"); // 'rdc_only' | 'with_dc_invoice'
  const [materialDocTypeFilter, setMaterialDocTypeFilter] = useState("All");
  const [materialSummary, setMaterialSummary] = useState({
    totalRDCs: 0,
    totalBarcodes: 0,
    activeBarcodes: 0,
    returnedBarcodes: 0,
    closedBarcodes: 0,
    dcInternalCount: 0,
    dcFocCount: 0,
    invoiceCount: 0,
  });
  const [materialExporting, setMaterialExporting] = useState(null); // null | 'excel' | 'pdf'

  // Fetch data strictly on-demand when a specific report module is opened
  const fetchData = async (isPullToRefresh = false) => {
    if (viewMode === "hub") {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    try {
      if (isPullToRefresh) setRefreshing(true);
      else setLoading(true);

      const sDateStr = formatDateYYYYMMDD(startDateObj);
      const eDateStr = formatDateYYYYMMDD(endDateObj);

      // Detail Mode: Fetch ONLY the clicked module's data
      if (activeModule === "attendance") {
        const res = await api.get(`/attendance/history?startDate=${sDateStr}&endDate=${eDateStr}`);
        setAttendanceData(Array.isArray(res.data?.data) ? res.data.data : []);
      } else if (activeModule === "leaves") {
        const res = await api.get(`/leaves/my-leaves?startDate=${sDateStr}&endDate=${eDateStr}`);
        setLeavesData(Array.isArray(res.data?.data) ? res.data.data : []);
        setLeaveQuotas(Array.isArray(res.data?.quotas) ? res.data.quotas : []);
      } else if (activeModule === "expense") {
        const res = await api.get(`/expense/claims?limit=100&scope=my&excludeTagged=true&startDate=${sDateStr}&endDate=${eDateStr}`);
        setExpenseData(Array.isArray(res.data?.data) ? res.data.data : []);
      } else if (activeModule === "visits") {
        const res = await api.get(`/visits?scope=my&startDate=${sDateStr}&endDate=${eDateStr}`);
        setVisitsData(Array.isArray(res.data?.data) ? res.data.data : []);
      } else if (activeModule === "material") {
        try {
          const res = await api.get("/material/reports/unified", {
            params: {
              scope: "mine",
              mode: materialReportMode,
              startDate: sDateStr,
              endDate: eDateStr,
              limit: 500,
            },
          });
          const mData = res.data?.data || [];
          setMaterialData(Array.isArray(mData) ? mData : []);
          if (res.data?.summary) {
            setMaterialSummary(res.data.summary);
          }
        } catch (mErr) {
          console.warn("Material report fetch warning:", mErr?.message);
          setMaterialData([]);
        }
      }
    } catch (err) {
      console.error(`Failed to load report data:`, err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    setSelectedStatusFilter("All");
    setMaterialDocTypeFilter("All");
    setSearchQuery("");
    setCurrentPage(1);
    if (viewMode === "detail") {
      fetchData();
    } else {
      setLoading(false);
      setRefreshing(false);
    }
  }, [viewMode, activeModule, startDateObj, endDateObj, materialReportMode]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedStatusFilter, materialDocTypeFilter, searchQuery]);

  const mapMobileMaterialStatusParam = (label) => {
    if (!label || label === "All") return "";
    const k = label.toLowerCase();
    if (k === "active") return "active_open";
    if (k === "pending") return "pending";
    if (k === "in transit") return "in_transit";
    if (k === "closed") return "closed";
    if (k === "rejected") return "rejected";
    return "";
  };

  const handleExportMaterialReport = async (format) => {
    if (materialExporting) return;
    try {
      setMaterialExporting(format);
      const sDateStr = formatDateYYYYMMDD(startDateObj);
      const eDateStr = formatDateYYYYMMDD(endDateObj);
      const params = {
        scope: "mine",
        mode: materialReportMode,
        startDate: sDateStr,
        endDate: eDateStr,
      };
      const statusParam = mapMobileMaterialStatusParam(selectedStatusFilter);
      if (statusParam) params.status = statusParam;
      if (materialDocTypeFilter && materialDocTypeFilter !== "All") {
        params.documentType = materialDocTypeFilter === "RDC Only" ? "rdc_only" : materialDocTypeFilter;
      }
      if (searchQuery.trim()) params.search = searchQuery.trim();

      const endpointPath =
        format === "pdf"
          ? "/material/reports/unified/export-pdf"
          : "/material/reports/unified/export-excel";
      const ext = format === "pdf" ? "pdf" : "xlsx";
      const mimeType =
        format === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      const fileName = `My_Material_Report_${materialReportMode}_${sDateStr}_to_${eDateStr}.${ext}`;

      if (Platform.OS === "web") {
        const res = await api.get(endpointPath, { params, responseType: "blob" });
        const blob = new Blob([res.data], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute("download", fileName);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        return;
      }

      const { getSecureToken } = require("../../../utils/secureStorage");
      const { getApiUrl } = require("../../../utils/imageUrl");
      const FileSystem = require("expo-file-system/legacy");
      const token = await getSecureToken();
      const baseUrl = String(api?.defaults?.baseURL || getApiUrl() || "").replace(/\/+$/, "");
      const qs = Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null && String(v) !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&");
      const downloadUrl = `${baseUrl}${endpointPath}?${qs}`;
      const targetUri = `${FileSystem.cacheDirectory || ""}${Date.now()}_${fileName}`;

      const dl = await FileSystem.downloadAsync(downloadUrl, targetUri, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (dl?.status && dl.status !== 200) {
        throw new Error(`Export failed (HTTP ${dl.status})`);
      }

      if (Platform.OS === "android" && typeof FileSystem.getContentUriAsync === "function") {
        try {
          const contentUri = await FileSystem.getContentUriAsync(dl.uri);
          await Linking.openURL(contentUri);
          return;
        } catch (_) {
          // Fall back to native Share sheet if no viewer app is installed
        }
      }

      await Share.share({
        url: dl.uri,
        title: fileName,
        message: fileName,
      });
    } catch (err) {
      console.warn("Material report export error:", err);
      Alert.alert(
        "Export Failed",
        err?.message || `Unable to download ${format === "pdf" ? "PDF" : "Excel"} report right now.`
      );
    } finally {
      setMaterialExporting(null);
    }
  };

  // Handle Preset selection
  const handlePresetSelect = (presetKey) => {
    setActivePreset(presetKey);
    const now = new Date();

    if (presetKey === "today") {
      setStartDateObj(now);
      setEndDateObj(now);
    } else if (presetKey === "this_week") {
      const day = now.getDay() || 7;
      const mon = new Date(now);
      mon.setDate(now.getDate() - day + 1);
      setStartDateObj(mon);
      setEndDateObj(now);
    } else if (presetKey === "this_month") {
      setStartDateObj(getFirstDayOfMonth());
      setEndDateObj(now);
    } else if (presetKey === "last_30_days") {
      const past = new Date(now);
      past.setDate(now.getDate() - 30);
      setStartDateObj(past);
      setEndDateObj(now);
    } else if (presetKey === "custom") {
      setTempStartDate(startDateObj);
      setTempEndDate(endDateObj);
      setShowDatePickerModal(true);
    }
  };

  // Apply custom date range
  const handleApplyCustomDates = () => {
    if (tempStartDate > tempEndDate) {
      Alert.alert("Invalid Date Range", "Start Date cannot be later than End Date.");
      return;
    }
    setStartDateObj(tempStartDate);
    setEndDateObj(tempEndDate);
    setShowDatePickerModal(false);
    setActivePreset("custom");
  };

  // Open a specific report from the hub
  const handleOpenReportModule = (moduleKey) => {
    setActiveModule(moduleKey);
    setViewMode("detail");
    setSelectedStatusFilter("All");
    setSearchQuery("");
  };

  // ─────────────────────────────────────────────────────────────
  // 1. ATTENDANCE CALCULATIONS & FILTERING
  // ─────────────────────────────────────────────────────────────
  const attendanceFiltered = useMemo(() => {
    if (!Array.isArray(attendanceData)) return [];
    // Client-side deduplication by unique day to prevent duplicate punches for the same day
    const seenDates = new Set();
    const uniqueAttendance = [];
    for (const item of attendanceData) {
      if (!item) continue;
      const dateKey = String(item.date || item.punchIn?.time || item._id || "").split("T")[0];
      if (dateKey && !seenDates.has(dateKey)) {
        seenDates.add(dateKey);
        uniqueAttendance.push(item);
      } else if (!dateKey) {
        uniqueAttendance.push(item);
      }
    }

    return uniqueAttendance.filter((item) => {
      const itemStatus = safeText(item.status, "Present").toLowerCase();
      const filter = selectedStatusFilter.toLowerCase();

      let statusMatch = filter === "all";
      if (!statusMatch) {
        if (filter === "present") {
          statusMatch = itemStatus === "present" || itemStatus.includes("present") || itemStatus === "half day" || (!itemStatus.includes("absent") && !itemStatus.includes("leave") && !itemStatus.includes("not punched") && !!item.punchIn?.time);
        } else if (filter === "absent") {
          statusMatch = itemStatus === "absent" || itemStatus.includes("absent") || itemStatus.includes("not punched") || (!item.punchIn?.time && !item.isOnLeave && !itemStatus.includes("leave"));
        } else if (filter === "half day") {
          statusMatch = itemStatus.includes("half");
        } else if (filter === "leave") {
          statusMatch = itemStatus.includes("leave") || item.isOnLeave;
        } else {
          statusMatch = itemStatus.includes(filter);
        }
      }

      const q = searchQuery.toLowerCase().trim();
      const inAddr = safeText(item.punchIn?.location?.address).toLowerCase();
      const outAddr = safeText(item.punchOut?.location?.address).toLowerCase();
      const dateStr = formatDateDisplay(item.date || item.punchIn?.time).toLowerCase();

      const searchMatch = !q || inAddr.includes(q) || outAddr.includes(q) || dateStr.includes(q);

      return statusMatch && searchMatch;
    });
  }, [attendanceData, selectedStatusFilter, searchQuery]);

  const attendanceStats = useMemo(() => {
    const total = Array.isArray(attendanceData) ? attendanceData.length : 0;
    let present = 0;
    let absent = 0;
    let outsidePunches = 0;
    let totalWorkHours = 0;
    let totalBreaks = 0;

    if (Array.isArray(attendanceData)) {
      attendanceData.forEach((item) => {
        if (!item) return;
        const s = safeText(item.status, "Present").toLowerCase();
        if (s === "present" || (s !== "absent" && !s.includes("leave") && item.punchIn?.time)) present++;
        else if (s === "absent") absent++;
        if (item.punchIn?.isOutside || item.punchOut?.isOutside) outsidePunches++;
        if (item.workingHours) totalWorkHours += Number(item.workingHours) || 0;
        if (Array.isArray(item.breaks)) totalBreaks += item.breaks.length;
      });
    }

    return {
      total,
      present,
      absent,
      outsidePunches,
      totalWorkHours: formatDurationHours(totalWorkHours),
      totalBreaks,
    };
  }, [attendanceData]);

  // ─────────────────────────────────────────────────────────────
  // 2. LEAVES CALCULATIONS & FILTERING
  // ─────────────────────────────────────────────────────────────
  const leavesFiltered = useMemo(() => {
    if (!Array.isArray(leavesData)) return [];
    return leavesData.filter((item) => {
      if (!item) return false;
      const itemStatus = safeText(item.status, "pending").toLowerCase();
      const filter = selectedStatusFilter.toLowerCase();

      let statusMatch = filter === "all";
      if (!statusMatch) {
        if (filter === "approved") statusMatch = itemStatus === "approved";
        else if (filter === "pending") statusMatch = itemStatus === "pending" || itemStatus === "applied";
        else if (filter === "rejected") statusMatch = itemStatus === "rejected" || itemStatus === "cancelled";
        else statusMatch = itemStatus.includes(filter);
      }

      const q = searchQuery.toLowerCase().trim();
      const typeStr = safeText(item.leaveType || item.type).toLowerCase();
      const reasonStr = safeText(item.reason).toLowerCase();
      const decisionNoteStr = safeText(item.rejectionReason || item.adminNote).toLowerCase();
      const approverStr = safeText(item.actionedByName || item.actionedBy?.fullName || item.actionedBy?.name || item.approverId?.fullName || item.approverId?.name).toLowerCase();
      const dateStr = formatDateDisplay(item.startDate || item.createdAt).toLowerCase();

      const searchMatch = !q || typeStr.includes(q) || reasonStr.includes(q) || decisionNoteStr.includes(q) || approverStr.includes(q) || dateStr.includes(q);

      return statusMatch && searchMatch;
    });
  }, [leavesData, selectedStatusFilter, searchQuery]);

  const leavesStats = useMemo(() => {
    let approved = 0;
    let approvedDays = 0;
    let pending = 0;
    let rejected = 0;

    if (Array.isArray(leavesData)) {
      leavesData.forEach((item) => {
        if (!item) return;
        const s = safeText(item.status, "pending").toLowerCase();
        const days = item.durationDays || (item.duration === "Half Day" ? 0.5 : (item.daysCount || 1));
        if (s === "approved") {
          approved++;
          approvedDays += (Number(days) || 0);
        } else if (s === "pending" || s === "applied") {
          pending++;
        } else if (s === "rejected" || s === "cancelled") {
          rejected++;
        }
      });
    }

    return { total: Array.isArray(leavesData) ? leavesData.length : 0, approved, approvedDays, pending, rejected };
  }, [leavesData]);

  // ─────────────────────────────────────────────────────────────
  // 3. EXPENSE CLAIMS CALCULATIONS & FILTERING
  // ─────────────────────────────────────────────────────────────
  const expenseFiltered = useMemo(() => {
    return expenseData.filter((item) => {
      // In reports, do not show tagged claims for tagged employees (strictly own submitted claims)
      if (item && item.isApplicant === false) return false;
      const s = safeText(item.status, "SUBMITTED").toUpperCase();
      const p = safeText(item.paymentStatus, "").toUpperCase();
      const filter = selectedStatusFilter.toUpperCase();

      let statusMatch = filter === "ALL";
      if (!statusMatch) {
        if (filter.includes("PAID") || filter.includes("SETTLED")) {
          statusMatch = ["PAID", "SETTLED", "DISBURSED"].includes(s) || ["PAID", "DISBURSED"].includes(p);
        } else if (filter.includes("REJECT")) {
          statusMatch = ["REJECTED", "HR_REJECTED", "ACCOUNTS_REJECTED"].includes(s) || p === "REJECTED";
        } else if (filter.includes("PENDING")) {
          const isPaid = ["PAID", "SETTLED", "DISBURSED"].includes(s) || ["PAID", "DISBURSED"].includes(p);
          const isRej = ["REJECTED", "HR_REJECTED", "ACCOUNTS_REJECTED"].includes(s) || p === "REJECTED";
          statusMatch = !isPaid && !isRej;
        } else {
          statusMatch = s === filter || s.includes(filter) || p === filter;
        }
      }

      const q = searchQuery.toLowerCase().trim();
      const claimNum = safeText(item.claimNumber).toLowerCase();
      const typeStr = safeText(item.claimType).toLowerCase();
      const purposeStr = safeText(item.trip?.purpose || item.purpose).toLowerCase();
      const claimant = safeText(item.submittedBy?.name || item.submittedByName || item.employeeClaims?.[0]?.employee?.name).toLowerCase();

      const searchMatch =
        !q ||
        claimNum.includes(q) ||
        typeStr.includes(q) ||
        purposeStr.includes(q) ||
        claimant.includes(q);

      return statusMatch && searchMatch;
    });
  }, [expenseData, selectedStatusFilter, searchQuery]);

  const expenseStats = useMemo(() => {
    let totalRequested = 0;
    let paid = 0;
    let pending = 0;
    let rejected = 0;

    if (Array.isArray(expenseData)) {
      expenseData.forEach((item) => {
        if (!item || item.isApplicant === false) return;
        const req = item.userRequested !== undefined ? Number(item.userRequested) : Number(item.grandRequested || item.amount || 0);
        const allowed = item.userAllowed !== undefined ? Number(item.userAllowed) : Number(item.grandAllowed || req);
        const s = safeText(item.status, "SUBMITTED").toUpperCase();
        const p = safeText(item.paymentStatus, "").toUpperCase();

        totalRequested += (isNaN(req) ? 0 : req);

        if (["PAID", "SETTLED", "DISBURSED"].includes(s) || ["PAID", "DISBURSED"].includes(p)) {
          const paidVal = item.userAllowed !== undefined ? Number(item.userAllowed) : (Number(item.paidAmount || item.disbursement?.amount) || allowed);
          paid += (isNaN(paidVal) ? 0 : paidVal);
        } else if (["REJECTED", "HR_REJECTED", "ACCOUNTS_REJECTED"].includes(s) || p === "REJECTED") {
          rejected += (isNaN(req) ? 0 : req);
        } else {
          pending += (isNaN(allowed) ? 0 : allowed);
        }
      });
    }

    return {
      totalCount: Array.isArray(expenseData) ? expenseData.length : 0,
      totalRequested,
      paid,
      settled: paid,
      pending,
      rejected,
    };
  }, [expenseData]);

  // ─────────────────────────────────────────────────────────────
  // 4. CUSTOMER VISITS CALCULATIONS & FILTERING
  // ─────────────────────────────────────────────────────────────
  const visitsFiltered = useMemo(() => {
    if (!Array.isArray(visitsData)) return [];
    return visitsData.filter((item) => {
      if (!item) return false;
      const s = safeText(item.status || item.approvalStatus, "To Do").toLowerCase().replace(/[\s_-]+/g, "");
      const filter = selectedStatusFilter.toLowerCase().replace(/[\s_-]+/g, "");

      let statusMatch = filter === "all";
      if (!statusMatch) {
        if (filter === "completed") statusMatch = s === "completed" || s === "done";
        else if (filter === "inprogress") statusMatch = s === "inprogress" || s === "ongoing";
        else if (filter === "todo") statusMatch = s === "todo" || s === "scheduled" || s === "upcoming" || s === "pending";
        else if (filter === "overdue") statusMatch = s === "overdue" || s === "over_due";
        else statusMatch = s.includes(filter) || filter.includes(s);
      }

      const q = searchQuery.toLowerCase().trim();
      const custName = safeText(item.customerName || item.clientName || item.customerId?.customerName).toLowerCase();
      const purpose = safeText(item.purpose || item.reason || item.notes).toLowerCase();
      const location = safeText(item.location || item.address).toLowerCase();
      const emp = safeText(item.employeeName).toLowerCase();

      const searchMatch = !q || custName.includes(q) || purpose.includes(q) || location.includes(q) || emp.includes(q);

      return statusMatch && searchMatch;
    });
  }, [visitsData, selectedStatusFilter, searchQuery]);

  const visitsStats = useMemo(() => {
    let completed = 0;
    let inProgress = 0;
    let todoUpcoming = 0;
    let overdue = 0;
    let customerVisits = 0;
    let selfVisits = 0;

    if (Array.isArray(visitsData)) {
      visitsData.forEach((item) => {
        if (!item) return;
        const s = safeText(item.status || item.approvalStatus).toLowerCase();
        if (s === "completed" || s === "done") completed++;
        else if (s === "in progress" || s === "ongoing") inProgress++;
        else if (s === "overdue" || s === "over_due") overdue++;
        else todoUpcoming++;

        const typeStr = safeText(item.visitType || item.type, "customer").toLowerCase();
        if (typeStr.includes("self")) selfVisits++;
        else customerVisits++;
      });
    }

    return {
      total: Array.isArray(visitsData) ? visitsData.length : 0,
      completed,
      inProgress,
      todoUpcoming,
      overdue,
      customerVisits,
      selfVisits,
    };
  }, [visitsData]);

  // ─────────────────────────────────────────────────────────────
  // 5. MATERIAL MOVEMENTS CALCULATIONS & FILTERING
  // ─────────────────────────────────────────────────────────────
  const materialFiltered = useMemo(() => {
    if (!Array.isArray(materialData)) return [];
    return materialData.filter((item) => {
      if (!item) return false;
      const rawStatus = safeText(item.rdcStatus || item.status, "").toLowerCase().trim();
      const filter = selectedStatusFilter.toLowerCase().trim();

      let statusMatch = filter === "all";
      if (!statusMatch) {
        if (filter === "active") {
          statusMatch = ["active", "partially_returned", "ready_for_return_checklist"].includes(rawStatus);
        } else if (filter === "pending") {
          statusMatch = ["draft", "submitted", "tl_approved", "mgt_approved", "store_accepted", "ready_for_dispatch", "ready_for_dispatch_checklist"].includes(rawStatus);
        } else if (filter === "in transit") {
          statusMatch = ["dispatched", "handler_assigned"].includes(rawStatus);
        } else if (filter === "closed") {
          statusMatch = ["closed", "completed"].includes(rawStatus);
        } else if (filter === "rejected") {
          statusMatch = ["rejected", "cancelled"].includes(rawStatus);
        } else {
          statusMatch = rawStatus.includes(filter);
        }
      }

      let docTypeMatch = materialDocTypeFilter === "All";
      if (!docTypeMatch) {
        if (materialReportMode === "with_dc_invoice") {
          const ct = safeText(item.conversionType, "RDC Only").toLowerCase();
          docTypeMatch = ct === materialDocTypeFilter.toLowerCase();
        } else {
          const convArr = Array.isArray(item.conversionTypes) ? item.conversionTypes : [];
          if (materialDocTypeFilter === "RDC Only") {
            docTypeMatch = convArr.length === 0;
          } else {
            docTypeMatch = convArr.some((ct) => String(ct).toLowerCase() === materialDocTypeFilter.toLowerCase());
          }
        }
      }

      const q = searchQuery.toLowerCase().trim();
      const hay = [
        item.transactionId,
        item.barcode,
        item.materialName,
        item.materialsSummary,
        item.customers,
        item.customerName,
        item.requesterName,
        item.currentOwnerName,
        item.departmentName,
        item.conversionType,
        item.tallyDispatchVoucher,
        item.tallyConversionVoucher,
        item.documentNumber,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      const searchMatch = !q || hay.includes(q);
      return statusMatch && docTypeMatch && searchMatch;
    });
  }, [materialData, selectedStatusFilter, materialDocTypeFilter, materialReportMode, searchQuery]);

  const materialStats = useMemo(() => {
    const converted =
      (materialSummary.dcInternalCount || 0) +
      (materialSummary.dcFocCount || 0) +
      (materialSummary.invoiceCount || 0);
    return {
      totalRDCs: materialSummary.totalRDCs || 0,
      activeBarcodes: materialSummary.activeBarcodes || 0,
      returnedBarcodes: materialSummary.returnedBarcodes || 0,
      converted,
      totalBarcodes: materialSummary.totalBarcodes || 0,
    };
  }, [materialSummary]);

  // Dynamic Status Options for Active Module
  const statusFilterOptions = useMemo(() => {
    if (activeModule === "attendance") {
      return ["All", "Present", "Absent", "Half Day", "Leave"];
    } else if (activeModule === "leaves") {
      return ["All", "Approved", "Pending", "Rejected"];
    } else if (activeModule === "expense") {
      return ["All", "Pending", "Paid", "Rejected"];
    } else if (activeModule === "visits") {
      return ["All", "Completed", "In Progress", "To Do", "Overdue"];
    } else if (activeModule === "material") {
      return ["All", "Active", "Pending", "In Transit", "Closed", "Rejected"];
    }
    return ["All"];
  }, [activeModule]);

  // Pagination calculations across ALL 5 report modules
  const activeTotalRecords =
    activeModule === "attendance"
      ? attendanceFiltered.length
      : activeModule === "leaves"
        ? leavesFiltered.length
        : activeModule === "expense"
          ? expenseFiltered.length
          : activeModule === "visits"
            ? visitsFiltered.length
            : materialFiltered.length;

  const totalPages = Math.max(1, Math.ceil(activeTotalRecords / MOBILE_PAGE_SIZE));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const pageStartIdx = (safeCurrentPage - 1) * MOBILE_PAGE_SIZE;
  const pageEndIdx = Math.min(activeTotalRecords, pageStartIdx + MOBILE_PAGE_SIZE);

  const paginatedAttendance = useMemo(
    () => attendanceFiltered.slice(pageStartIdx, pageStartIdx + MOBILE_PAGE_SIZE),
    [attendanceFiltered, pageStartIdx]
  );
  const paginatedLeaves = useMemo(
    () => leavesFiltered.slice(pageStartIdx, pageStartIdx + MOBILE_PAGE_SIZE),
    [leavesFiltered, pageStartIdx]
  );
  const paginatedExpense = useMemo(
    () => expenseFiltered.slice(pageStartIdx, pageStartIdx + MOBILE_PAGE_SIZE),
    [expenseFiltered, pageStartIdx]
  );
  const paginatedVisits = useMemo(
    () => visitsFiltered.slice(pageStartIdx, pageStartIdx + MOBILE_PAGE_SIZE),
    [visitsFiltered, pageStartIdx]
  );
  const paginatedMaterial = useMemo(
    () => materialFiltered.slice(pageStartIdx, pageStartIdx + MOBILE_PAGE_SIZE),
    [materialFiltered, pageStartIdx]
  );

  const handlePageChange = (nextPage) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  };

  const currentModuleConfig = REPORT_MODULES.find((m) => m.key === activeModule) || REPORT_MODULES[0];

  return (
    <View className="flex-1 bg-[#f8fafc]">
      <StatusBar barStyle="light-content" backgroundColor="#0f172a" />

      {/* ── TOP HEADER BAR (CLEAN & DIRECT) ── */}
      <View className="bg-slate-900 pt-12 pb-5 px-5 rounded-b-[32px] shadow-md">
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-3 flex-1">
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                if (viewMode === "detail") {
                  setViewMode("hub");
                  setSelectedStatusFilter("All");
                  setSearchQuery("");
                } else {
                  if (navigation.canGoBack()) {
                    navigation.goBack();
                  } else {
                    navigation.navigate("HRScreen");
                  }
                }
              }}
              className="w-10 h-10 rounded-full bg-white/10 items-center justify-center border border-white/10"
            >
              <ArrowLeft size={20} color="#ffffff" />
            </TouchableOpacity>

            <View className="flex-1">
              <Text className="text-white text-xl font-bold tracking-tight" numberOfLines={1}>
                {viewMode === "hub" ? "Reports Hub" : currentModuleConfig.title}
              </Text>
              <Text className="text-slate-400 text-xs font-semibold mt-0.5" numberOfLines={1}>
                {viewMode === "hub"
                  ? "Enterprise reporting & analytics"
                  : currentModuleConfig.subtitle}
              </Text>
            </View>
          </View>

          {/* Quick Action Buttons (Home & Refresh) */}
          <View className="flex-row items-center gap-2">
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => navigation.navigate("HRScreen")}
              className="w-10 h-10 rounded-full bg-white/10 items-center justify-center border border-white/10"
            >
              <Home size={18} color="#ffffff" />
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => fetchData()}
              disabled={loading}
              className="w-10 h-10 rounded-full bg-white/10 items-center justify-center border border-white/10"
            >
              {loading ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <RefreshCw size={18} color="#ffffff" />
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <ScrollView
        ref={scrollViewRef}
        className="flex-1"
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        refreshControl={
          viewMode === "detail" ? (
            <RefreshControl refreshing={refreshing} onRefresh={() => fetchData(true)} colors={["#4f46e5"]} />
          ) : undefined
        }
      >
        {/* ── DATE FILTER BAR (SHOWN IN DETAIL MODE ONLY) ── */}
        {viewMode === "detail" && (
          <View className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-2xs mb-3.5">
            <View className="flex-row items-center justify-between pb-2.5 border-b border-slate-100 mb-2.5">
              <View className="flex-row items-center gap-2">
                <Calendar size={15} color="#4f46e5" />
                <Text className="text-xs font-bold text-slate-800">
                  {formatDateDisplay(startDateObj)} — {formatDateDisplay(endDateObj)}
                </Text>
              </View>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  setTempStartDate(startDateObj);
                  setTempEndDate(endDateObj);
                  setShowDatePickerModal(true);
                }}
                className="flex-row items-center gap-1.5 bg-indigo-50 px-3 py-1.5 rounded-xl border border-indigo-100"
              >
                <SlidersHorizontal size={12} color="#4f46e5" />
                <Text className="text-[11px] font-bold text-indigo-600">Change</Text>
              </TouchableOpacity>
            </View>

            {/* Horizontal Preset Range Pills */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              nestedScrollEnabled={true}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 8 }}
              className="flex-row"
            >
              {PRESET_RANGES.map((preset) => {
                const isSelected = activePreset === preset.key;
                return (
                  <TouchableOpacity
                    key={preset.key}
                    activeOpacity={0.85}
                    hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                    onPress={() => handlePresetSelect(preset.key)}
                    className={`px-3 py-1.5 rounded-xl border ${isSelected
                      ? "bg-indigo-600 border-indigo-600 shadow-2xs"
                      : "bg-slate-50 border-slate-200"
                      }`}
                  >
                    <Text
                      className={`text-[11px] font-bold ${isSelected ? "text-white" : "text-slate-600"
                        }`}
                    >
                      {preset.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* ═════════════════════════════════════════════════════════ */}
        {/* ── VIEW MODE 1: HUB VIEW (ON-DEMAND MODULE SELECTOR) ─── */}
        {/* ═════════════════════════════════════════════════════════ */}
        {viewMode === "hub" ? (
          <View style={{ gap: 12 }}>
            <Text className="text-xs font-bold text-slate-400 tracking-wider px-1">
              Select a Report to Load
            </Text>

            {REPORT_MODULES.map((mod) => {
              const Icon = mod.icon;

              const hubMeta =
                mod.key === "attendance"
                  ? ["Daily Punches", "Work Hours", "Breaks"]
                  : mod.key === "leaves"
                    ? ["Leave Balances", "Requests", "Status"]
                    : mod.key === "expense"
                      ? ["My Claims", "Settlements", "Status"]
                      : mod.key === "visits"
                        ? ["Client Visits", "GPS Logs", "Outcomes"]
                        : ["My RDCs", "DC & Invoice", "Excel / PDF"];

              return (
                <TouchableOpacity
                  key={mod.key}
                  activeOpacity={0.85}
                  onPress={() => handleOpenReportModule(mod.key)}
                  style={{ gap: 10 }}
                  className="bg-white rounded-2xl p-4 border border-slate-200 shadow-2xs"
                >
                  <View className="flex-row items-center justify-between">
                    <View className="flex-row items-center gap-3 flex-1 mr-2">
                      <View
                        className="w-11 h-11 rounded-2xl items-center justify-center border shrink-0"
                        style={{ backgroundColor: mod.bg, borderColor: mod.border }}
                      >
                        <Icon size={21} color={mod.color} />
                      </View>

                      <View className="flex-1 min-w-0">
                        <Text className="text-sm font-bold text-slate-900" numberOfLines={1}>{mod.title}</Text>
                        <Text className="text-[11px] font-semibold text-slate-400 mt-0.5" numberOfLines={1}>{mod.subtitle}</Text>
                      </View>
                    </View>

                    <View className="w-8 h-8 rounded-full bg-slate-50 border border-slate-200 items-center justify-center shrink-0">
                      <ChevronRight size={16} color="#64748b" />
                    </View>
                  </View>

                  <Text className="text-xs text-slate-600 leading-5">{mod.description}</Text>

                  <View className="flex-row items-center flex-wrap" style={{ gap: 6 }}>
                    {hubMeta.map((tag) => (
                      <View key={tag} className="bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/80">
                        <Text className="text-[10px] font-bold text-slate-600">{tag}</Text>
                      </View>
                    ))}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        ) : (
          /* ═════════════════════════════════════════════════════════ */
          /* ── VIEW MODE 2: MODULE DETAIL VIEW ───────────────────── */
          /* ═════════════════════════════════════════════════════════ */
          <View style={{ gap: 14 }}>
            {/* ── 1. COMPACT 2X2 KPI SUMMARY CARDS ── */}
            {activeModule === "attendance" && (
              <View className="flex-row flex-wrap justify-between" style={{ rowGap: 10 }}>
                <CompactKpiCard
                  icon={CalendarCheck}
                  iconColor="#059669"
                  iconBg="#ecfdf5"
                  iconBorder="#d1fae5"
                  value={attendanceStats.present}
                  valueClass="text-emerald-600"
                  label="Present Days"
                  sublabel="Tap to filter"
                  active={selectedStatusFilter === "Present"}
                  activeClass="border-emerald-500 bg-emerald-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Present" ? "All" : "Present")}
                />
                <CompactKpiCard
                  icon={XCircle}
                  iconColor="#e11d48"
                  iconBg="#fff1f2"
                  iconBorder="#ffe4e6"
                  value={attendanceStats.absent}
                  valueClass="text-rose-600"
                  label="Absent Days"
                  sublabel="Tap to filter"
                  active={selectedStatusFilter === "Absent"}
                  activeClass="border-rose-500 bg-rose-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Absent" ? "All" : "Absent")}
                />
                <CompactKpiCard
                  icon={Clock}
                  iconColor="#4f46e5"
                  iconBg="#eef2ff"
                  iconBorder="#e0e7ff"
                  value={attendanceStats.totalWorkHours}
                  valueClass="text-indigo-600"
                  label="Work Hours"
                  sublabel="Across logs"
                  active={selectedStatusFilter === "All"}
                  activeClass="border-indigo-500 bg-indigo-50/50"
                  onPress={() => setSelectedStatusFilter("All")}
                />
                <CompactKpiCard
                  icon={MapPin}
                  iconColor="#d97706"
                  iconBg="#fffbeb"
                  iconBorder="#fef3c7"
                  value={attendanceStats.outsidePunches}
                  valueClass="text-amber-600"
                  label="Outside Punches"
                  sublabel="Flagged"
                />
              </View>
            )}

            {activeModule === "leaves" && (
              <View style={{ gap: 10 }}>
                {/* Leave Quota Ribbon */}
                {Array.isArray(leaveQuotas) && leaveQuotas.length > 0 ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    nestedScrollEnabled={true}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                    className="flex-row"
                  >
                    {leaveQuotas.map((q, idx) => (
                      <View key={idx} className="bg-rose-50 border border-rose-100 px-3 py-2 rounded-xl min-w-[100px]">
                        <Text className="text-[10px] font-bold text-rose-500">{safeText(q.leaveType, "Leave")}</Text>
                        <Text className="text-sm font-bold text-rose-700 mt-0.5">
                          {safeText(q.balance ?? q.availableDays ?? 0)} <Text className="text-[10px] font-bold text-rose-400">Left</Text>
                        </Text>
                      </View>
                    ))}
                  </ScrollView>
                ) : null}

                <View className="flex-row flex-wrap justify-between" style={{ rowGap: 10 }}>
                  <CompactKpiCard
                    icon={CheckCircle2}
                    iconColor="#059669"
                    iconBg="#ecfdf5"
                    iconBorder="#d1fae5"
                    value={leavesStats.approved}
                    valueClass="text-emerald-600"
                    label="Approved"
                    sublabel="Tap to filter"
                    active={selectedStatusFilter === "Approved"}
                    activeClass="border-emerald-500 bg-emerald-50/50"
                    onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Approved" ? "All" : "Approved")}
                  />
                  <CompactKpiCard
                    icon={Hourglass}
                    iconColor="#d97706"
                    iconBg="#fffbeb"
                    iconBorder="#fef3c7"
                    value={leavesStats.pending}
                    valueClass="text-amber-600"
                    label="Pending"
                    sublabel="Tap to filter"
                    active={selectedStatusFilter === "Pending"}
                    activeClass="border-amber-500 bg-amber-50/50"
                    onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Pending" ? "All" : "Pending")}
                  />
                  <CompactKpiCard
                    icon={XCircle}
                    iconColor="#e11d48"
                    iconBg="#fff1f2"
                    iconBorder="#ffe4e6"
                    value={leavesStats.rejected}
                    valueClass="text-rose-600"
                    label="Rejected"
                    sublabel="Tap to filter"
                    active={selectedStatusFilter === "Rejected"}
                    activeClass="border-rose-500 bg-rose-50/50"
                    onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Rejected" ? "All" : "Rejected")}
                  />
                  <CompactKpiCard
                    icon={CalendarDays}
                    iconColor="#4f46e5"
                    iconBg="#eef2ff"
                    iconBorder="#e0e7ff"
                    value={leavesStats.approvedDays}
                    valueClass="text-indigo-600"
                    label="Approved Days"
                    sublabel={`${leavesStats.total} apps`}
                  />
                </View>
              </View>
            )}

            {activeModule === "expense" && (
              <View className="flex-row flex-wrap justify-between" style={{ rowGap: 10 }}>
                <CompactKpiCard
                  icon={Receipt}
                  iconColor="#4f46e5"
                  iconBg="#eef2ff"
                  iconBorder="#e0e7ff"
                  value={`₹ ${Number(expenseStats.totalRequested || 0).toLocaleString("en-IN")}`}
                  valueClass="text-slate-900"
                  label="Total Requested"
                  sublabel={`${expenseStats.totalCount ?? 0} claims`}
                  active={selectedStatusFilter === "All"}
                  activeClass="border-indigo-500 bg-indigo-50/50"
                  onPress={() => setSelectedStatusFilter("All")}
                />
                <CompactKpiCard
                  icon={CheckSquare}
                  iconColor="#059669"
                  iconBg="#ecfdf5"
                  iconBorder="#d1fae5"
                  value={`₹ ${Number(expenseStats.paid || 0).toLocaleString("en-IN")}`}
                  valueClass="text-emerald-700"
                  label="Paid Claims"
                  sublabel="Settled"
                  active={selectedStatusFilter === "Paid"}
                  activeClass="border-emerald-500 bg-emerald-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Paid" ? "All" : "Paid")}
                />
                <CompactKpiCard
                  icon={Hourglass}
                  iconColor="#d97706"
                  iconBg="#fffbeb"
                  iconBorder="#fef3c7"
                  value={`₹ ${Number(expenseStats.pending || 0).toLocaleString("en-IN")}`}
                  valueClass="text-amber-600"
                  label="Pending Claims"
                  sublabel="In review"
                  active={selectedStatusFilter === "Pending"}
                  activeClass="border-amber-500 bg-amber-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Pending" ? "All" : "Pending")}
                />
                <CompactKpiCard
                  icon={XCircle}
                  iconColor="#dc2626"
                  iconBg="#fff1f2"
                  iconBorder="#ffe4e6"
                  value={`₹ ${Number(expenseStats.rejected || 0).toLocaleString("en-IN")}`}
                  valueClass="text-rose-600"
                  label="Rejected"
                  sublabel="Not approved"
                  active={selectedStatusFilter === "Rejected"}
                  activeClass="border-rose-500 bg-rose-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Rejected" ? "All" : "Rejected")}
                />
              </View>
            )}

            {activeModule === "visits" && (
              <View className="flex-row flex-wrap justify-between" style={{ rowGap: 10 }}>
                <CompactKpiCard
                  icon={CheckCircle2}
                  iconColor="#059669"
                  iconBg="#ecfdf5"
                  iconBorder="#d1fae5"
                  value={visitsStats.completed}
                  valueClass="text-emerald-600"
                  label="Completed"
                  sublabel="Visits done"
                  active={selectedStatusFilter === "Completed"}
                  activeClass="border-emerald-500 bg-emerald-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Completed" ? "All" : "Completed")}
                />
                <CompactKpiCard
                  icon={Clock}
                  iconColor="#d97706"
                  iconBg="#fffbeb"
                  iconBorder="#fef3c7"
                  value={visitsStats.inProgress}
                  valueClass="text-amber-600"
                  label="In Progress"
                  sublabel="Active now"
                  active={selectedStatusFilter === "In Progress"}
                  activeClass="border-amber-500 bg-amber-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "In Progress" ? "All" : "In Progress")}
                />
                <CompactKpiCard
                  icon={Calendar}
                  iconColor="#2563eb"
                  iconBg="#eff6ff"
                  iconBorder="#dbeafe"
                  value={visitsStats.todoUpcoming}
                  valueClass="text-blue-600"
                  label="Scheduled"
                  sublabel="Upcoming"
                  active={selectedStatusFilter === "To Do"}
                  activeClass="border-blue-500 bg-blue-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "To Do" ? "All" : "To Do")}
                />
                <CompactKpiCard
                  icon={AlertCircle}
                  iconColor="#e11d48"
                  iconBg="#fff1f2"
                  iconBorder="#ffe4e6"
                  value={visitsStats.overdue}
                  valueClass="text-rose-600"
                  label="Overdue"
                  sublabel="Missed"
                  active={selectedStatusFilter === "Overdue"}
                  activeClass="border-rose-500 bg-rose-50/50"
                  onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Overdue" ? "All" : "Overdue")}
                />
              </View>
            )}

            {activeModule === "material" && (
              <View style={{ gap: 12 }}>
                {/* Report Mode Toggle + Export Buttons */}
                <View style={{ gap: 10 }} className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-2xs">
                  <View className="flex-row" style={{ gap: 8 }}>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => {
                        if (materialReportMode !== "rdc_only") {
                          setMaterialData([]);
                          setMaterialReportMode("rdc_only");
                        }
                      }}
                      className={`flex-1 py-2 px-3 rounded-xl border items-center ${
                        materialReportMode === "rdc_only"
                          ? "bg-indigo-600 border-indigo-600"
                          : "bg-slate-50 border-slate-200"
                      }`}
                    >
                      <Text
                        className={`text-xs font-bold ${
                          materialReportMode === "rdc_only" ? "text-white" : "text-slate-700"
                        }`}
                      >
                        Whole RDCs
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      onPress={() => {
                        if (materialReportMode !== "with_dc_invoice") {
                          setMaterialData([]);
                          setMaterialReportMode("with_dc_invoice");
                        }
                      }}
                      className={`flex-1 py-2 px-3 rounded-xl border items-center ${
                        materialReportMode === "with_dc_invoice"
                          ? "bg-indigo-600 border-indigo-600"
                          : "bg-slate-50 border-slate-200"
                      }`}
                    >
                      <Text
                        className={`text-xs font-bold ${
                          materialReportMode === "with_dc_invoice" ? "text-white" : "text-slate-700"
                        }`}
                      >
                        With DC / Invoice
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {/* Styled Excel & PDF Download Buttons */}
                  <View className="flex-row" style={{ gap: 8 }}>
                    <TouchableOpacity
                      activeOpacity={0.85}
                      disabled={!!materialExporting || loading}
                      onPress={() => handleExportMaterialReport("excel")}
                      className="flex-1 flex-row items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-emerald-600"
                    >
                      {materialExporting === "excel" ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <FileSpreadsheet size={15} color="#ffffff" />
                      )}
                      <Text className="text-xs font-bold text-white">
                        {materialExporting === "excel" ? "Exporting..." : "Export Excel"}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.85}
                      disabled={!!materialExporting || loading}
                      onPress={() => handleExportMaterialReport("pdf")}
                      className="flex-1 flex-row items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-indigo-600"
                    >
                      {materialExporting === "pdf" ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <FileText size={15} color="#ffffff" />
                      )}
                      <Text className="text-xs font-bold text-white">
                        {materialExporting === "pdf" ? "Exporting..." : "Export PDF"}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* 4 Compact KPI Cards */}
                <View className="flex-row flex-wrap justify-between" style={{ rowGap: 10 }}>
                  <CompactKpiCard
                    icon={Package}
                    iconColor="#4f46e5"
                    iconBg="#eef2ff"
                    iconBorder="#e0e7ff"
                    value={materialStats.totalRDCs}
                    valueClass="text-indigo-700"
                    label="My RDCs"
                    sublabel={`${materialStats.totalBarcodes} barcodes`}
                    onPress={() => setSelectedStatusFilter("All")}
                  />
                  <CompactKpiCard
                    icon={CheckCircle2}
                    iconColor="#059669"
                    iconBg="#ecfdf5"
                    iconBorder="#d1fae5"
                    value={materialStats.activeBarcodes}
                    valueClass="text-emerald-700"
                    label="Active Items"
                    sublabel="In hand"
                    active={selectedStatusFilter === "Active"}
                    activeClass="border-emerald-500 bg-emerald-50/50"
                    onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Active" ? "All" : "Active")}
                  />
                  <CompactKpiCard
                    icon={Truck}
                    iconColor="#d97706"
                    iconBg="#fffbeb"
                    iconBorder="#fef3c7"
                    value={materialStats.returnedBarcodes}
                    valueClass="text-amber-600"
                    label="Returned"
                    sublabel="To store"
                    onPress={() => setSelectedStatusFilter(selectedStatusFilter === "Closed" ? "All" : "Closed")}
                  />
                  <CompactKpiCard
                    icon={Receipt}
                    iconColor="#2563eb"
                    iconBg="#eff6ff"
                    iconBorder="#dbeafe"
                    value={materialStats.converted}
                    valueClass="text-blue-600"
                    label="DC / Invoice"
                    sublabel="Converted"
                    onPress={() => {
                      if (materialReportMode !== "with_dc_invoice") {
                        setMaterialData([]);
                        setMaterialReportMode("with_dc_invoice");
                      }
                    }}
                  />
                </View>
              </View>
            )}

            {/* ── 2. SEARCH & STATUS CHIP FILTER BAR ── */}
            <View className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-2xs" style={{ gap: 10 }}>
              <View className="flex-row items-center bg-slate-50 px-3 py-2.5 rounded-xl border border-slate-200">
                <Search size={15} color="#94a3b8" />
                <TextInput
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={`Search ${currentModuleConfig.shortLabel.toLowerCase()} records...`}
                  placeholderTextColor="#94a3b8"
                  className="flex-1 ml-2 text-xs font-bold text-slate-800 p-0"
                />
                {searchQuery.length > 0 ? (
                  <TouchableOpacity onPress={() => setSearchQuery("")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <X size={15} color="#94a3b8" />
                  </TouchableOpacity>
                ) : null}
              </View>

              {/* Status Chips */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                nestedScrollEnabled={true}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                className="flex-row"
              >
                {statusFilterOptions.map((st) => {
                  const isSelected = selectedStatusFilter === st;
                  return (
                    <TouchableOpacity
                      key={st}
                      activeOpacity={0.8}
                      hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                      onPress={() => setSelectedStatusFilter(st)}
                      className={`px-3.5 py-1.5 rounded-xl border ${isSelected
                        ? "bg-slate-900 border-slate-900 shadow-2xs"
                        : "bg-slate-50 border-slate-200"
                        }`}
                    >
                      <Text
                        className={`text-xs font-bold ${isSelected ? "text-white" : "text-slate-600"
                          }`}
                      >
                        {st}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* Document Type Filter Chips (Material Movement only) */}
              {activeModule === "material" && (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  nestedScrollEnabled={true}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                  className="flex-row"
                >
                  {["All", "RDC Only", "DC Internal", "DC FOC", "Invoice"].map((dt) => {
                    const isSelected = materialDocTypeFilter === dt;
                    return (
                      <TouchableOpacity
                        key={dt}
                        activeOpacity={0.8}
                        onPress={() => setMaterialDocTypeFilter(dt)}
                        className={`px-3 py-1.5 rounded-xl border ${
                          isSelected
                            ? "bg-indigo-600 border-indigo-600"
                            : "bg-indigo-50/50 border-indigo-100"
                        }`}
                      >
                        <Text
                          className={`text-[11px] font-bold ${
                            isSelected ? "text-white" : "text-indigo-700"
                          }`}
                        >
                          {dt}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}
            </View>

            {/* ── 3. RECORDS LIST ── */}
            <View style={{ gap: 10 }}>
              <View className="flex-row items-center justify-between px-1">
                <Text className="text-xs font-extrabold text-slate-500 tracking-wide">
                  {activeTotalRecords > 0
                    ? `Showing ${pageStartIdx + 1}–${pageEndIdx} of ${activeTotalRecords} records`
                    : "Records (0)"}
                </Text>

                {(selectedStatusFilter !== "All" || materialDocTypeFilter !== "All" || searchQuery.length > 0) ? (
                  <TouchableOpacity
                    onPress={() => {
                      setSelectedStatusFilter("All");
                      setMaterialDocTypeFilter("All");
                      setSearchQuery("");
                    }}
                    className="px-2.5 py-1 bg-slate-100 rounded-lg border border-slate-200"
                  >
                    <Text className="text-[10px] font-bold text-slate-600">Clear Filters</Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {loading ? (
                <View className="py-12 items-center justify-center">
                  <ActivityIndicator size="small" color="#4f46e5" />
                  <Text className="text-xs font-bold text-slate-400 mt-2">Loading records...</Text>
                </View>
              ) : (
                <>
                  {/* 1. ATTENDANCE CARDS */}
                  {activeModule === "attendance" && (
                    attendanceFiltered.length === 0 ? (
                      <View className="bg-white rounded-3xl p-8 items-center justify-center border border-slate-200 shadow-2xs">
                        <CalendarCheck size={36} color="#94a3b8" />
                        <Text className="text-sm font-bold text-slate-800 mt-3">No Attendance Records Found</Text>
                        <Text className="text-xs text-slate-400 text-center mt-1 max-w-xs">
                          {selectedStatusFilter !== "All"
                            ? `No records matching status "${selectedStatusFilter}" in the selected date range.`
                            : "No punch logs recorded for this period."}
                        </Text>
                        {selectedStatusFilter !== "All" ? (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => setSelectedStatusFilter("All")}
                            className="mt-4 px-4 py-2 bg-indigo-50 rounded-xl border border-indigo-100"
                          >
                            <Text className="text-xs font-bold text-indigo-600">Show All Statuses</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => handlePresetSelect("this_month")}
                            className="mt-4 px-4 py-2 bg-slate-100 rounded-xl border border-slate-200"
                          >
                            <Text className="text-xs font-bold text-slate-700">View This Month</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : (
                      paginatedAttendance.map((item, idx) => {
                        const statusLower = safeText(item.status, "present").toLowerCase();
                        const isPresent = statusLower === "present";
                        const isAbsent = statusLower === "absent";
                        const isHalf = statusLower === "half day";

                        return (
                          <View
                            key={item._id || idx}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-3"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2.5">
                              <View className="flex-row items-center gap-2">
                                <Calendar size={15} color="#2563eb" />
                                <Text className="text-xs font-extrabold text-slate-900">
                                  {formatDateDisplay(item.date || item.punchIn?.time)}
                                </Text>
                              </View>

                              <View className="flex-row items-center gap-2">
                                {Number(item.workingHours) > 0 ? (
                                  <View className="bg-emerald-50 px-2 py-0.5 rounded-lg border border-emerald-100">
                                    <Text className="text-[10px] font-bold text-emerald-700">
                                      {formatDurationHours(item.workingHours)}
                                    </Text>
                                  </View>
                                ) : null}

                                <View
                                  className={`px-2.5 py-0.5 rounded-lg ${isPresent
                                    ? "bg-emerald-100"
                                    : isAbsent
                                      ? "bg-rose-100"
                                      : isHalf
                                        ? "bg-amber-100"
                                        : "bg-slate-100"
                                    }`}
                                >
                                  <Text
                                    className={`text-[10px] font-extrabold ${isPresent
                                      ? "text-emerald-800"
                                      : isAbsent
                                        ? "text-rose-800"
                                        : isHalf
                                          ? "text-amber-800"
                                          : "text-slate-700"
                                      }`}
                                  >
                                    {safeText(item.status, "Neutral")}
                                  </Text>
                                </View>
                              </View>
                            </View>

                            <View className="flex-row gap-3">
                              <View className="flex-1 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                                <Text className="text-[10px] font-bold text-slate-400">PUNCH IN</Text>
                                <Text className="text-xs font-bold text-slate-900 mt-0.5">
                                  {item.punchIn?.time ? format12hrTime(item.punchIn.time) : "--:--"}
                                </Text>
                                {item.punchIn?.location?.address ? (
                                  <Text className="text-[10px] font-semibold text-slate-500 mt-1" numberOfLines={1}>
                                    {safeText(item.punchIn.location.address)}
                                  </Text>
                                ) : null}
                                {item.punchIn?.isOutside ? (
                                  <Text className="text-[9px] font-bold text-amber-600 mt-0.5">⚠️ Outside</Text>
                                ) : null}
                              </View>

                              <View className="flex-1 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                                <Text className="text-[10px] font-bold text-slate-400">PUNCH OUT</Text>
                                <Text className="text-xs font-bold text-slate-900 mt-0.5">
                                  {item.punchOut?.time ? format12hrTime(item.punchOut.time) : "--:--"}
                                </Text>
                                {item.punchOut?.location?.address ? (
                                  <Text className="text-[10px] font-semibold text-slate-500 mt-1" numberOfLines={1}>
                                    {safeText(item.punchOut.location.address)}
                                  </Text>
                                ) : null}
                                {item.punchOut?.isOutside ? (
                                  <Text className="text-[9px] font-bold text-amber-600 mt-0.5">⚠️ Outside</Text>
                                ) : null}
                              </View>
                            </View>

                            {Array.isArray(item.breaks) && item.breaks.length > 0 ? (
                              <View className="flex-row items-center gap-1.5 pt-1">
                                <Coffee size={13} color="#64748b" />
                                <Text className="text-[11px] font-bold text-slate-600">
                                  {item.breaks.length} break(s) taken
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        );
                      })
                    )
                  )}

                  {/* 2. LEAVES CARDS */}
                  {activeModule === "leaves" && (
                    leavesFiltered.length === 0 ? (
                      <View className="bg-white rounded-3xl p-8 items-center justify-center border border-slate-200 shadow-2xs">
                        <CalendarDays size={36} color="#94a3b8" />
                        <Text className="text-sm font-bold text-slate-800 mt-3">No Leave Applications Found</Text>
                        <Text className="text-xs text-slate-400 text-center mt-1 max-w-xs">
                          {selectedStatusFilter !== "All"
                            ? `No leaves matching status "${selectedStatusFilter}".`
                            : "No leave applications in this date window."}
                        </Text>
                        {selectedStatusFilter !== "All" ? (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => setSelectedStatusFilter("All")}
                            className="mt-4 px-4 py-2 bg-indigo-50 rounded-xl border border-indigo-100"
                          >
                            <Text className="text-xs font-bold text-indigo-600">Show All Leaves</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => handlePresetSelect("this_month")}
                            className="mt-4 px-4 py-2 bg-slate-100 rounded-xl border border-slate-200"
                          >
                            <Text className="text-xs font-bold text-slate-700">View This Month</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : (
                      paginatedLeaves.map((item, idx) => {
                        const statusLower = safeText(item.status, "pending").toLowerCase();
                        const isApp = statusLower === "approved";
                        const isRej = statusLower === "rejected";

                        return (
                          <View
                            key={item._id || idx}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-2.5"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2">
                              <View className="flex-row items-center gap-2">
                                <View className="bg-rose-50 px-2 py-0.5 rounded-lg border border-rose-100">
                                  <Text className="text-[11px] font-extrabold text-rose-700">
                                    {safeText(item.leaveType, "Leave")}
                                  </Text>
                                </View>
                                <Text className="text-[11px] font-bold text-slate-500">
                                  {safeText(item.duration, "Full Day")}
                                </Text>
                              </View>

                              <View
                                className={`px-2.5 py-0.5 rounded-lg ${isApp
                                  ? "bg-emerald-100"
                                  : isRej
                                    ? "bg-rose-100"
                                    : "bg-amber-100"
                                  }`}
                              >
                                <Text
                                  className={`text-[10px] font-extrabold ${isApp
                                    ? "text-emerald-800"
                                    : isRej
                                      ? "text-rose-800"
                                      : "text-amber-800"
                                    }`}
                                >
                                  {safeText(item.status, "Pending")}
                                </Text>
                              </View>
                            </View>

                            <View className="flex-row items-center justify-between">
                              <Text className="text-xs font-bold text-slate-800">
                                {formatDateDisplay(item.startDate)} → {formatDateDisplay(item.endDate || item.startDate)}
                              </Text>
                              <Text className="text-[11px] font-extrabold text-indigo-600">
                                {item.duration === "Half Day" ? "0.5 Day" : `${item.durationDays || item.daysCount || 1} Day(s)`}
                              </Text>
                            </View>

                            {item.reason ? (
                              <Text className="text-xs text-slate-600 font-medium bg-slate-50 p-2 rounded-xl">
                                "{safeText(item.reason)}"
                              </Text>
                            ) : null}

                            {(() => {
                              const actorName = safeText(
                                item.actionedByName ||
                                item.actionedBy?.fullName ||
                                item.actionedBy?.name ||
                                item.approverId?.fullName ||
                                item.approverId?.name
                              );
                              const decisionReason = isRej ? safeText(item.rejectionReason || item.adminNote).trim() : '';
                              if (!actorName && !decisionReason) return null;
                              return (
                                <View
                                  className={`p-2.5 rounded-xl border space-y-1 ${isRej
                                    ? "bg-rose-50 border-rose-100"
                                    : isApp
                                      ? "bg-emerald-50 border-emerald-100"
                                      : "bg-indigo-50/60 border-indigo-100"
                                    }`}
                                >
                                  {actorName ? (
                                    <Text
                                      className={`text-[11px] font-bold ${isRej
                                        ? "text-rose-700"
                                        : isApp
                                          ? "text-emerald-700"
                                          : "text-indigo-700"
                                        }`}
                                    >
                                      {isApp ? "Approved by: " : isRej ? "Rejected by: " : "Approver: "}
                                      {actorName}
                                    </Text>
                                  ) : null}
                                  {decisionReason ? (
                                    <Text
                                      className={`text-[11px] font-semibold ${isRej ? "text-rose-600" : "text-slate-700"}`}
                                    >
                                      {isRej ? "Rejection Reason: " : "Approval Note: "}
                                      {decisionReason}
                                    </Text>
                                  ) : null}
                                </View>
                              );
                            })()}
                          </View>
                        );
                      })
                    )
                  )}

                  {/* 3. EXPENSE CARDS */}
                  {activeModule === "expense" && (
                    expenseFiltered.length === 0 ? (
                      <View className="bg-white rounded-3xl p-8 items-center justify-center border border-slate-200 shadow-2xs">
                        <Receipt size={36} color="#94a3b8" />
                        <Text className="text-sm font-bold text-slate-800 mt-3">No Expense Claims Found</Text>
                        <Text className="text-xs text-slate-400 text-center mt-1 max-w-xs">
                          {selectedStatusFilter !== "All"
                            ? `No claims matching "${selectedStatusFilter}".`
                            : "No expense claims found in this period."}
                        </Text>
                        {selectedStatusFilter !== "All" ? (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => setSelectedStatusFilter("All")}
                            className="mt-4 px-4 py-2 bg-indigo-50 rounded-xl border border-indigo-100"
                          >
                            <Text className="text-xs font-bold text-indigo-600">Show All Claims</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => handlePresetSelect("this_month")}
                            className="mt-4 px-4 py-2 bg-slate-100 rounded-xl border border-slate-200"
                          >
                            <Text className="text-xs font-bold text-slate-700">View This Month</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : (
                      paginatedExpense.map((claim, idx) => {
                        const s = safeText(claim.status, "DRAFT").toUpperCase();
                        const p = safeText(claim.paymentStatus, "").toUpperCase();
                        const isSettled = ["SETTLED", "PAID", "DISBURSED"].includes(s) || ["PAID", "DISBURSED"].includes(p);
                        const isRej = ["REJECTED", "HR_REJECTED", "ACCOUNTS_REJECTED"].includes(s) || p === "REJECTED";
                        const isDraft = s === "DRAFT" || s === "RETURNED";
                        let displayStatus = "PENDING";
                        if (isSettled) displayStatus = "PAID";
                        else if (isRej) displayStatus = "REJECTED";
                        else if (isDraft) displayStatus = "DRAFT";

                        return (
                          <View
                            key={claim._id || idx}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-3"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2">
                              <View>
                                <Text className="text-xs font-bold text-slate-900">
                                  {safeText(claim.claimNumber, `EXP-${idx + 1}`)}
                                </Text>
                                <Text className="text-[10px] font-semibold text-slate-400">
                                  {formatDateDisplay(claim.createdAt || claim.submittedAt)}
                                </Text>
                              </View>

                              <View
                                className={`px-2.5 py-1 rounded-xl ${isSettled
                                  ? "bg-emerald-100"
                                  : isRej
                                    ? "bg-rose-100"
                                    : isDraft
                                      ? "bg-slate-100"
                                      : "bg-amber-100"
                                  }`}
                              >
                                <Text
                                  className={`text-[10px] font-bold ${isSettled
                                    ? "text-emerald-800"
                                    : isRej
                                      ? "text-rose-800"
                                      : isDraft
                                        ? "text-slate-700"
                                        : "text-amber-800"
                                    }`}
                                >
                                  {displayStatus}
                                </Text>
                              </View>
                            </View>

                            <View className="flex-row items-center justify-between">
                              <Text className="text-xs font-extrabold text-slate-800" numberOfLines={1}>
                                {safeText(claim.trip?.purpose || claim.trip?.customerName || claim.claimType, "General Claim")}
                              </Text>
                              {claim.trip?.destination ? (
                                <Text className="text-[11px] font-bold text-slate-500">
                                  📍 {safeText(claim.trip.destination)}
                                </Text>
                              ) : null}
                            </View>

                            {/* Shared Lodging or Separate Tagged Indicator */}
                            {claim.isLodgingCoveredByOther ? (
                              <View className="bg-indigo-50 border border-indigo-100 rounded-xl p-2 flex-row items-center gap-1.5">
                                <Text className="text-[11px] font-bold text-indigo-700">
                                  🛌 Shared Room covered by {safeText(claim.submittedByName || claim.submittedBy?.name, "Colleague")} · ₹0 claimed by you
                                </Text>
                              </View>
                            ) : (!claim.isApplicant && claim.submittedBy ? (
                              <View className="bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1 self-start">
                                <Text className="text-[10px] font-extrabold text-slate-700">
                                  👥 Your Separate Share (Filed by {safeText(claim.submittedByName || claim.submittedBy?.name, "Colleague")})
                                </Text>
                              </View>
                            ) : null)}

                            <View className="flex-row items-center justify-between bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                              <View>
                                <Text className="text-[10px] font-bold text-slate-400">YOUR REQUESTED</Text>
                                <Text className="text-xs font-bold text-slate-900">
                                  ₹ {Number(claim.userRequested !== undefined ? claim.userRequested : (claim.grandRequested || 0)).toLocaleString("en-IN")}
                                </Text>
                              </View>

                              <View>
                                <Text className="text-[10px] font-bold text-slate-400">YOUR ALLOWED</Text>
                                <Text className="text-xs font-bold text-blue-600">
                                  ₹ {Number(claim.userAllowed !== undefined ? claim.userAllowed : (claim.grandAllowed || 0)).toLocaleString("en-IN")}
                                </Text>
                              </View>

                              <View>
                                <Text className="text-[10px] font-bold text-slate-400">PAID AMOUNT</Text>
                                <Text className="text-xs font-bold text-emerald-700">
                                  ₹ {Number((isSettled ? (claim.userAllowed !== undefined ? claim.userAllowed : (claim.paidAmount || claim.disbursement?.amount || claim.grandAllowed)) : 0) || 0).toLocaleString("en-IN")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        );
                      })
                    )
                  )}

                  {/* 4. CUSTOMER VISITS CARDS */}
                  {activeModule === "visits" && (
                    visitsFiltered.length === 0 ? (
                      <View className="bg-white rounded-3xl p-8 items-center justify-center border border-slate-200 shadow-2xs">
                        <MapPin size={36} color="#94a3b8" />
                        <Text className="text-sm font-bold text-slate-800 mt-3">No Customer Visits Found</Text>
                        <Text className="text-xs text-slate-400 text-center mt-1 max-w-xs">
                          {selectedStatusFilter !== "All"
                            ? `No visits matching status "${selectedStatusFilter}".`
                            : "No scheduled visits in this date range."}
                        </Text>
                        {selectedStatusFilter !== "All" ? (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => setSelectedStatusFilter("All")}
                            className="mt-4 px-4 py-2 bg-indigo-50 rounded-xl border border-indigo-100"
                          >
                            <Text className="text-xs font-bold text-indigo-600">Show All Visits</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => handlePresetSelect("this_month")}
                            className="mt-4 px-4 py-2 bg-slate-100 rounded-xl border border-slate-200"
                          >
                            <Text className="text-xs font-bold text-slate-700">View This Month</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : (
                      paginatedVisits.map((visit, idx) => {
                        const s = safeText(visit.status, "").toLowerCase().replace(/\s+/g, "_");
                        const isDone = s === "completed";
                        const isProg = s === "in_progress";
                        const isOver = s === "over_due" || s === "overdue";

                        return (
                          <View
                            key={visit._id || idx}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-2.5"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2">
                              <View className="flex-row items-center gap-2">
                                <View className="bg-pink-50 px-2 py-0.5 rounded-lg border border-pink-100">
                                  <Text className="text-[10px] font-bold text-pink-700">
                                    {visit.visitType === "customer" ? "Customer Visit" : "Self Visit"}
                                  </Text>
                                </View>
                                <Text className="text-xs font-bold text-slate-800">
                                  {formatDateDisplay(visit.scheduledDate)} · {safeText(visit.scheduledTime)}
                                </Text>
                              </View>

                              <View
                                className={`px-2.5 py-0.5 rounded-lg ${isDone
                                  ? "bg-emerald-100"
                                  : isProg
                                    ? "bg-amber-100"
                                    : isOver
                                      ? "bg-rose-100"
                                      : "bg-blue-100"
                                  }`}
                              >
                                <Text
                                  className={`text-[10px] font-extrabold ${isDone
                                    ? "text-emerald-800"
                                    : isProg
                                      ? "text-amber-800"
                                      : isOver
                                        ? "text-rose-800"
                                        : "text-blue-800"
                                    }`}
                                >
                                  {safeText(visit.status, "Upcoming")}
                                </Text>
                              </View>
                            </View>

                            <Text className="text-xs font-extrabold text-slate-900">
                              {safeText(visit.customerName || visit.customerId?.customerName || visit.customerId, "Location Visit")}
                            </Text>

                            {visit.reason ? (
                              <Text className="text-xs text-slate-600 font-medium">
                                {safeText(visit.reason)}
                              </Text>
                            ) : null}

                            {(visit.checkInTime || visit.checkOutTime) ? (
                              <View className="flex-row items-center justify-between bg-slate-50 p-2 rounded-xl border border-slate-100">
                                <Text className="text-[11px] font-semibold text-slate-600">
                                  In: {format12hrTime(visit.checkInTime)}
                                </Text>
                                <Text className="text-[11px] font-semibold text-slate-600">
                                  Out: {format12hrTime(visit.checkOutTime)}
                                </Text>
                                {visit.duration ? (
                                  <Text className="text-[11px] font-bold text-indigo-600">
                                    {safeText(visit.duration)}
                                  </Text>
                                ) : null}
                              </View>
                            ) : null}
                          </View>
                        );
                      })
                    )
                  )}

                  {/* 5. MATERIAL MOVEMENT CARDS */}
                  {activeModule === "material" && (
                    materialFiltered.length === 0 ? (
                      <View className="bg-white rounded-3xl p-8 items-center justify-center border border-slate-200 shadow-2xs">
                        <Package size={36} color="#94a3b8" />
                        <Text className="text-sm font-bold text-slate-800 mt-3">No Material Records Found</Text>
                        <Text className="text-xs text-slate-400 text-center mt-1 max-w-xs">
                          {selectedStatusFilter !== "All" || materialDocTypeFilter !== "All"
                            ? "No records match the active filters in this date range."
                            : "No material transactions or barcodes recorded for you in this period."}
                        </Text>
                        {selectedStatusFilter !== "All" || materialDocTypeFilter !== "All" ? (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => {
                              setSelectedStatusFilter("All");
                              setMaterialDocTypeFilter("All");
                            }}
                            className="mt-4 px-4 py-2 bg-indigo-50 rounded-xl border border-indigo-100"
                          >
                            <Text className="text-xs font-bold text-indigo-600">Reset Filters</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => handlePresetSelect("last_30_days")}
                            className="mt-4 px-4 py-2 bg-slate-100 rounded-xl border border-slate-200"
                          >
                            <Text className="text-xs font-bold text-slate-700">View Last 30 Days</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ) : materialReportMode === "with_dc_invoice" ? (
                      paginatedMaterial.map((row, idx) => {
                        const bcStatus = safeText(row.barcodeStatus, "Active");
                        const bcLow = bcStatus.toLowerCase();
                        const convType = safeText(row.conversionType, "RDC Only");
                        const hasRealBarcode = row.barcode && row.barcode !== "Not Dispatched";

                        return (
                          <TouchableOpacity
                            key={row.id || idx}
                            activeOpacity={0.85}
                            onPress={() => {
                              if (hasRealBarcode) {
                                navigation.navigate("BarcodeDetailScreen", { barcode: row.barcode });
                              } else if (row.transactionDbId) {
                                navigation.navigate("MaterialDetailScreen", { id: row.transactionDbId });
                              }
                            }}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-2.5"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2">
                              <View className="flex-1 mr-2">
                                <Text className="text-xs font-extrabold text-slate-900" numberOfLines={1}>
                                  {safeText(row.barcode, "Not Dispatched")}
                                </Text>
                                <Text className="text-[11px] font-semibold text-indigo-600 mt-0.5" numberOfLines={1}>
                                  {safeText(row.transactionId)} • {formatDateDisplay(row.rdcDate)}
                                </Text>
                              </View>
                              <View
                                className={`px-2.5 py-1 rounded-xl ${
                                  bcLow === "active"
                                    ? "bg-emerald-100"
                                    : bcLow === "returned"
                                      ? "bg-amber-100"
                                      : bcLow === "closed"
                                        ? "bg-slate-200"
                                        : "bg-indigo-100"
                                }`}
                              >
                                <Text
                                  className={`text-[10px] font-bold ${
                                    bcLow === "active"
                                      ? "text-emerald-800"
                                      : bcLow === "returned"
                                        ? "text-amber-800"
                                        : bcLow === "closed"
                                          ? "text-slate-700"
                                          : "text-indigo-800"
                                  }`}
                                >
                                  {bcStatus}
                                </Text>
                              </View>
                            </View>

                            <View className="flex-row items-center justify-between gap-2">
                              <Text className="text-xs font-bold text-slate-800 flex-1" numberOfLines={2}>
                                {safeText(row.materialName, "—")}
                              </Text>
                              <View
                                className={`px-2 py-0.5 rounded-lg border ${
                                  convType === "Invoice"
                                    ? "bg-blue-50 border-blue-200"
                                    : convType === "DC FOC"
                                      ? "bg-pink-50 border-pink-200"
                                      : convType === "DC Internal"
                                        ? "bg-violet-50 border-violet-200"
                                        : "bg-slate-50 border-slate-200"
                                }`}
                              >
                                <Text
                                  className={`text-[10px] font-bold ${
                                    convType === "Invoice"
                                      ? "text-blue-700"
                                      : convType === "DC FOC"
                                        ? "text-pink-700"
                                        : convType === "DC Internal"
                                          ? "text-violet-700"
                                          : "text-slate-500"
                                  }`}
                                >
                                  {convType}
                                </Text>
                              </View>
                            </View>

                            <View className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 space-y-1">
                              {row.customerName && row.customerName !== "—" ? (
                                <Text className="text-[11px] font-semibold text-slate-700">
                                  Customer: {safeText(row.customerName)}
                                </Text>
                              ) : null}
                              {row.printerType && row.printerType !== "—" ? (
                                <Text className="text-[11px] font-medium text-slate-600">
                                  Printer: {safeText(row.printerType)}{row.printerSerial ? ` (${safeText(row.printerSerial)})` : ""}
                                </Text>
                              ) : null}
                              <Text className="text-[11px] font-medium text-slate-500">
                                Tally Voucher: {safeText(row.tallyConversionVoucher !== "—" ? row.tallyConversionVoucher : row.tallyDispatchVoucher, "—")}
                              </Text>
                              {row.closedDate ? (
                                <Text className="text-[10px] font-semibold text-slate-400">
                                  Closed: {formatDateDisplay(row.closedDate)}{row.approvedBy && row.approvedBy !== "—" ? ` • By ${safeText(row.approvedBy)}` : ""}
                                </Text>
                              ) : null}
                            </View>
                          </TouchableOpacity>
                        );
                      })
                    ) : (
                      paginatedMaterial.map((txn, idx) => {
                        const s = safeText(txn.status, "submitted").toUpperCase();
                        const isDone = ["COMPLETED", "CLOSED"].includes(s);
                        const isActive = ["ACTIVE", "PARTIALLY_RETURNED"].includes(s);
                        const isRejected = ["REJECTED", "CANCELLED"].includes(s);

                        return (
                          <TouchableOpacity
                            key={txn.id || idx}
                            activeOpacity={0.85}
                            onPress={() => {
                              if (txn.transactionDbId) {
                                navigation.navigate("MaterialDetailScreen", { id: txn.transactionDbId });
                              }
                            }}
                            className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs mb-3 space-y-2.5"
                          >
                            <View className="flex-row items-center justify-between border-b border-slate-100 pb-2">
                              <View className="flex-1 mr-2">
                                <Text className="text-xs font-extrabold text-indigo-700">
                                  {safeText(txn.transactionId, `RDC-${idx + 1}`)}
                                </Text>
                                <Text className="text-[10px] font-semibold text-slate-400 mt-0.5">
                                  {formatDateDisplay(txn.date)}
                                  {txn.expectedReturnDate ? ` • Exp. Return: ${formatDateDisplay(txn.expectedReturnDate)}` : ""}
                                </Text>
                              </View>

                              <View
                                className={`px-2.5 py-1 rounded-xl ${
                                  isActive
                                    ? "bg-emerald-100"
                                    : isDone
                                      ? "bg-slate-200"
                                      : isRejected
                                        ? "bg-rose-100"
                                        : "bg-amber-100"
                                }`}
                              >
                                <Text
                                  className={`text-[10px] font-bold ${
                                    isActive
                                      ? "text-emerald-800"
                                      : isDone
                                        ? "text-slate-700"
                                        : isRejected
                                          ? "text-rose-800"
                                          : "text-amber-800"
                                  }`}
                                >
                                  {s.replace(/_/g, " ")}
                                </Text>
                              </View>
                            </View>

                            <Text className="text-xs font-bold text-slate-800" numberOfLines={2}>
                              {safeText(txn.materialsSummary, "—")}
                            </Text>

                            {txn.customers && txn.customers !== "—" ? (
                              <Text className="text-[11px] font-semibold text-slate-600" numberOfLines={1}>
                                Customer: {safeText(txn.customers)}
                              </Text>
                            ) : null}

                            <View className="flex-row items-center justify-between bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                              <View className="items-center flex-1 border-r border-slate-200">
                                <Text className="text-[10px] font-bold text-slate-400">ACTIVE</Text>
                                <Text className="text-xs font-extrabold text-emerald-700">{txn.activeBarcodes ?? 0}</Text>
                              </View>
                              <View className="items-center flex-1 border-r border-slate-200">
                                <Text className="text-[10px] font-bold text-slate-400">RETURNED</Text>
                                <Text className="text-xs font-extrabold text-amber-700">{txn.returnedBarcodes ?? 0}</Text>
                              </View>
                              <View className="items-center flex-1">
                                <Text className="text-[10px] font-bold text-slate-400">DC / INV</Text>
                                <Text className="text-xs font-extrabold text-blue-700">{txn.convertedBarcodes ?? 0}</Text>
                              </View>
                            </View>

                            {txn.tallyDispatchVoucher && txn.tallyDispatchVoucher !== "—" ? (
                              <Text className="text-[10px] font-semibold text-slate-500">
                                Tally Dispatch Voucher: {safeText(txn.tallyDispatchVoucher)}
                              </Text>
                            ) : null}
                          </TouchableOpacity>
                        );
                      })
                    )
                  )}

                  {/* ── PAGINATION BAR (ALL 5 MOBILE REPORT MODULES) ── */}
                  {activeTotalRecords > MOBILE_PAGE_SIZE && (
                    <View className="bg-white rounded-2xl p-3 border border-slate-200 shadow-2xs flex-row items-center justify-between mt-1">
                      <TouchableOpacity
                        activeOpacity={0.8}
                        disabled={safeCurrentPage <= 1}
                        onPress={() => handlePageChange(safeCurrentPage - 1)}
                        className={`flex-row items-center gap-1 px-3 py-2 rounded-xl border ${
                          safeCurrentPage <= 1
                            ? "bg-slate-50 border-slate-200 opacity-40"
                            : "bg-slate-100 border-slate-200"
                        }`}
                      >
                        <ChevronLeft size={14} color="#334155" />
                        <Text className="text-xs font-bold text-slate-700">Prev</Text>
                      </TouchableOpacity>

                      <View className="items-center">
                        <Text className="text-xs font-extrabold text-slate-800">
                          Page {safeCurrentPage} of {totalPages}
                        </Text>
                        <Text className="text-[10px] font-semibold text-slate-400">
                          {pageStartIdx + 1}–{pageEndIdx} of {activeTotalRecords}
                        </Text>
                      </View>

                      <TouchableOpacity
                        activeOpacity={0.8}
                        disabled={safeCurrentPage >= totalPages}
                        onPress={() => handlePageChange(safeCurrentPage + 1)}
                        className={`flex-row items-center gap-1 px-3 py-2 rounded-xl border ${
                          safeCurrentPage >= totalPages
                            ? "bg-slate-50 border-slate-200 opacity-40"
                            : "bg-indigo-600 border-indigo-600"
                        }`}
                      >
                        <Text className={`text-xs font-bold ${safeCurrentPage >= totalPages ? "text-slate-500" : "text-white"}`}>
                          Next
                        </Text>
                        <ChevronRight size={14} color={safeCurrentPage >= totalPages ? "#64748b" : "#ffffff"} />
                      </TouchableOpacity>
                    </View>
                  )}
                </>
              )}
            </View>
          </View>
        )}
      </ScrollView>

      {/* ── CUSTOM DATE RANGE MODAL ── */}
      <Modal
        visible={showDatePickerModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowDatePickerModal(false)}
      >
        <View className="flex-1 bg-black/60 items-center justify-center p-4">
          <View className="bg-white rounded-3xl p-5 w-full max-w-sm border border-slate-200 shadow-2xl">
            <View className="flex-row items-center justify-between border-b border-slate-100 pb-3 mb-4">
              <Text className="text-base font-bold text-slate-900">Select Date Range</Text>
              <TouchableOpacity onPress={() => setShowDatePickerModal(false)}>
                <X size={20} color="#94a3b8" />
              </TouchableOpacity>
            </View>

            {/* Start Date Button */}
            <View className="mb-3">
              <Text className="text-[11px] font-bold text-slate-400 tracking-wider mb-1.5">
                START DATE
              </Text>
              {Platform.OS === "web" ? (
                <input
                  type="date"
                  value={formatDateYYYYMMDD(tempStartDate)}
                  onChange={(e) => {
                    if (e.target.value) {
                      const parts = e.target.value.split("-");
                      if (parts.length === 3) {
                        setTempStartDate(new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
                      }
                    }
                  }}
                  style={{
                    backgroundColor: "#f8fafc",
                    border: "1px solid #cbd5e1",
                    padding: "10px 14px",
                    borderRadius: "14px",
                    fontSize: "13px",
                    fontWeight: "600",
                    color: "#1e293b",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                />
              ) : (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    setPickerMode("start");
                    setShowNativePicker(true);
                  }}
                  className="bg-slate-50 border border-slate-200 p-3 rounded-2xl flex-row items-center justify-between"
                >
                  <Text className="text-xs font-extrabold text-slate-800">
                    {formatDateDisplay(tempStartDate)}
                  </Text>
                  <Calendar size={16} color="#4f46e5" />
                </TouchableOpacity>
              )}
            </View>

            {/* End Date Button */}
            <View className="mb-5">
              <Text className="text-[11px] font-bold text-slate-400 tracking-wider mb-1.5">
                END DATE
              </Text>
              {Platform.OS === "web" ? (
                <input
                  type="date"
                  value={formatDateYYYYMMDD(tempEndDate)}
                  onChange={(e) => {
                    if (e.target.value) {
                      const parts = e.target.value.split("-");
                      if (parts.length === 3) {
                        setTempEndDate(new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
                      }
                    }
                  }}
                  style={{
                    backgroundColor: "#f8fafc",
                    border: "1px solid #cbd5e1",
                    padding: "10px 14px",
                    borderRadius: "14px",
                    fontSize: "13px",
                    fontWeight: "600",
                    color: "#1e293b",
                    width: "100%",
                    boxSizing: "border-box",
                  }}
                />
              ) : (
                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={() => {
                    setPickerMode("end");
                    setShowNativePicker(true);
                  }}
                  className="bg-slate-50 border border-slate-200 p-3 rounded-2xl flex-row items-center justify-between"
                >
                  <Text className="text-xs font-extrabold text-slate-800">
                    {formatDateDisplay(tempEndDate)}
                  </Text>
                  <Calendar size={16} color="#4f46e5" />
                </TouchableOpacity>
              )}
            </View>

            {/* Apply Button */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleApplyCustomDates}
              className="bg-indigo-600 py-3.5 rounded-2xl items-center shadow-md shadow-indigo-200"
            >
              <Text className="text-white text-xs font-extrabold">Apply Date Filter</Text>
            </TouchableOpacity>

            {/* Native DateTimePicker */}
            {showNativePicker && Platform.OS !== "web" ? (
              <DateTimePicker
                value={pickerMode === "start" ? tempStartDate : tempEndDate}
                mode="date"
                display={Platform.OS === "ios" ? "spinner" : "default"}
                onValueChange={(event, selectedDate) => {
                  setShowNativePicker(false);
                  if (selectedDate) {
                    if (pickerMode === "start") setTempStartDate(selectedDate);
                    else setTempEndDate(selectedDate);
                  }
                }}
                onDismiss={() => setShowNativePicker(false)}
              />
            ) : null}
          </View>
        </View>
      </Modal>

      {/* ── FIXED GLOBAL APP FOOTER WITH TAB 4 ACTIVE ── */}
      <GlobalAppFooter navigation={navigation} currentScreen="Reports" module="reports" />
    </View>
  );
};

export default ReportsScreen;
