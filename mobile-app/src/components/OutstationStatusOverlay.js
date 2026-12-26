import * as Location from "expo-location";
import { Clock, MapPin, Navigation, Send, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import expenseApi from "../modules/hr/expense/api/expenseApi";

const formatYMDToDMY = (ymd) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd))) return ymd || "";
  const [y, m, d] = String(ymd).split("-");
  return `${d}-${m}-${y}`;
};

const getLiveISTDateAndTime = () => {
  const now = new Date();
  const ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
  const dd = String(ist.getDate()).padStart(2, "0");
  const mm = String(ist.getMonth() + 1).padStart(2, "0");
  const yyyy = ist.getFullYear();
  const hh = ist.getHours();
  const min = String(ist.getMinutes()).padStart(2, "0");
  const period = hh >= 12 ? "PM" : "AM";
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return {
    dateDisplay: `${dd}-${mm}-${yyyy}`,
    timeDisplay: `${h12}:${min} ${period}`,
  };
};

/**
 * Shared Outstation Status Banner + Near-Workplace Close Popup + Outstation Request Card/Modal.
 * Mounted on Dashboard, Attendance, and Expense Claims screens.
 *
 * Strict visibility rules:
 * - Normal users below requestDistanceKm with no pending/grace session: renders nothing.
 * - Exempt levels: never renders any "Exempt Level" badge/notice.
 * - Normal users >= requestDistanceKm: shows "Request Outstation" card (auto-fetched Date, Time, GPS;
 *   editable Customer Name & Reason; no 2:00 PM cutoff hint in the form).
 * - Pending request: shows "Outstation Request Pending" banner until Reporting Manager decides.
 * - Active Outstation: shows Outstation banner (when showBanner=true) and "Are you back at work?"
 *   popup when punched in near workplace.
 */
export default function OutstationStatusOverlay({
  outstationState,
  onStateUpdated,
  showBanner = true,
  coords = null,
  address = "",
  bannerStyle = null,
}) {
  const [closing, setClosing] = useState(false);
  const [dismissedSessionId, setDismissedSessionId] = useState(null);

  // Request Outstation modal state
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [reason, setReason] = useState("");
  const [submittingReq, setSubmittingReq] = useState(false);
  const [resolvedGpsAddress, setResolvedGpsAddress] = useState("");
  const [resolvedCoords, setResolvedCoords] = useState(null);
  const [resolvingLoc, setResolvingLoc] = useState(false);
  const [modalAutoClock, setModalAutoClock] = useState(() => getLiveISTDateAndTime());

  const isActive = Boolean(outstationState?.isOutstationActive);
  const countdown = !isActive ? outstationState?.claimWindowCountdown || null : null;
  const shouldShowCountdown = Boolean(
    countdown && (showBanner || countdown.closedByAdminBackdate)
  );
  const pendingRequest = !isActive ? outstationState?.pendingRequest || null : null;
  const rejectedRequest = !isActive ? outstationState?.latestRejectedRequest || null : null;
  const canRequestOutstation = Boolean(!isActive && outstationState?.canRequestOutstation);
  const sessionId = outstationState?.activeSession?.id || (isActive ? "active" : null);
  const shouldPrompt =
    isActive &&
    Boolean(outstationState?.shouldPromptCloseOutstation) &&
    dismissedSessionId !== sessionId;

  useEffect(() => {
    if (!isActive) {
      setDismissedSessionId(null);
    }
  }, [isActive]);

  const openRequestModal = async () => {
    setCustomerName("");
    setReason("");
    setModalAutoClock(getLiveISTDateAndTime());
    setResolvedGpsAddress(address || "");
    setResolvedCoords(coords || null);
    setRequestModalOpen(true);

    // Best-effort live GPS + address resolution for display & submission proof
    try {
      setResolvingLoc(true);
      let c = coords && coords.lat != null && coords.lng != null ? coords : null;
      if (!c) {
        const fg = typeof Location.getForegroundPermissionsAsync === "function"
          ? await Location.getForegroundPermissionsAsync()
          : { status: "denied" };
        if (fg.status === "granted") {
          const pos =
            (await Location.getLastKnownPositionAsync().catch(() => null)) ||
            (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null));
          if (pos?.coords) {
            c = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            setResolvedCoords(c);
          }
        }
      }
      if (c && !address && typeof Location.reverseGeocodeAsync === "function") {
        const geo = await Location.reverseGeocodeAsync({ latitude: c.lat, longitude: c.lng }).catch(() => []);
        if (Array.isArray(geo) && geo[0]) {
          const g = geo[0];
          const parts = [g.name, g.street, g.district || g.subregion, g.city, g.region, g.postalCode]
            .filter(Boolean)
            .filter((v, i, arr) => arr.indexOf(v) === i);
          if (parts.length > 0) setResolvedGpsAddress(parts.join(", "));
        }
      }
    } catch (_) {
      // Non-fatal
    } finally {
      setResolvingLoc(false);
    }
  };

  const handleSubmitOutstationRequest = async () => {
    if (submittingReq) return;
    const cleanCustomer = customerName.trim();
    const cleanReason = reason.trim();
    if (cleanCustomer.length < 2) {
      Alert.alert("Customer Name Required", "Please enter the customer name.");
      return;
    }
    if (cleanReason.length < 3) {
      Alert.alert("Reason Required", "Please enter the reason for your outstation visit.");
      return;
    }

    const useCoords = resolvedCoords || coords || null;
    try {
      setSubmittingReq(true);
      const res = await expenseApi.submitOutstationRequest({
        customerName: cleanCustomer,
        reason: cleanReason,
        lat: useCoords?.lat ?? null,
        lng: useCoords?.lng ?? null,
        address: resolvedGpsAddress || address || "",
      });
      if (res?.success) {
        setRequestModalOpen(false);
        if (typeof onStateUpdated === "function") {
          const nextState = res.outstationState || {
            ...outstationState,
            canRequestOutstation: false,
            pendingRequest: res.data
              ? {
                  id: res.data._id,
                  status: "PENDING",
                  requestedDateIST: res.data.requestedDateIST,
                  requestedTimeIST: res.data.requestedTimeIST,
                  customerName: res.data.customerName,
                  reason: res.data.reason,
                  distanceKm: res.data.distanceKm,
                  approverName: res.data.approverName || "Reporting Manager",
                }
              : null,
          };
          onStateUpdated(nextState);
        }
        Alert.alert(
          "Request Sent",
          "Your Outstation request has been sent to your Reporting Manager for approval."
        );
      } else {
        Alert.alert(
          "Unable to Submit Request",
          res?.message || "Please try again."
        );
      }
    } finally {
      setSubmittingReq(false);
    }
  };

  if (!isActive) {
    const hasAnyNonActiveCard = Boolean(shouldShowCountdown || pendingRequest || canRequestOutstation);
    if (!hasAnyNonActiveCard) return null;

    const autoDateDisplay = modalAutoClock?.dateDisplay || (outstationState?.serverDateIST
      ? formatYMDToDMY(outstationState.serverDateIST)
      : getLiveISTDateAndTime().dateDisplay);
    const autoTimeDisplay = modalAutoClock?.timeDisplay || outstationState?.serverTimeLabel || getLiveISTDateAndTime().timeDisplay;
    const currentDistKm = outstationState?.currentDistanceKm;
    const reqThresholdKm = outstationState?.requestDistanceKm || 50;

    return (
      <>
        {shouldShowCountdown && (() => {
          const daysLeft = Number(countdown.daysRemaining) || 0;
          const badgeLabel = daysLeft === 0 ? "LAST DAY" : `${daysLeft}D LEFT`;
          const titleText =
            daysLeft === 0
              ? "Last Day to Submit Trip Claims"
              : `${daysLeft} Day${daysLeft === 1 ? "" : "s"} Left to Submit Trip Claims`;
          return (
            <View style={[styles.countdownBanner, bannerStyle]}>
              <View style={styles.bannerLeft}>
                <View style={styles.countdownIconBox}>
                  <Clock size={16} color="#ffffff" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.countdownTitle}>{titleText}</Text>
                  <Text style={styles.countdownSub}>{countdown.message}</Text>
                </View>
              </View>
              <View style={styles.countdownBadge}>
                <Text style={styles.countdownBadgeText}>{badgeLabel}</Text>
              </View>
            </View>
          );
        })()}

        {pendingRequest && (
          <View style={[styles.pendingBanner, bannerStyle]}>
            <View style={styles.bannerLeft}>
              <View style={styles.pendingIconBox}>
                <Clock size={16} color="#ffffff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.pendingTitle}>Outstation Request Pending</Text>
                <Text style={styles.pendingSub}>
                  Sent to {pendingRequest.approverName || "Reporting Manager"} · Customer: {pendingRequest.customerName} ({pendingRequest.distanceKm} km)
                </Text>
              </View>
            </View>
            <View style={styles.pendingBadge}>
              <Text style={styles.pendingBadgeText}>PENDING</Text>
            </View>
          </View>
        )}

        {canRequestOutstation && (
          <View style={[styles.requestCard, bannerStyle]}>
            <View style={styles.requestTopRow}>
              <View style={styles.bannerLeft}>
                <View style={styles.iconBox}>
                  <Navigation size={16} color="#ffffff" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.bannerTitle}>Outside Workplace ({currentDistKm} km)</Text>
                  <Text style={styles.bannerSub}>
                    Beyond {reqThresholdKm} km · Apply for Outstation approval from your Reporting Manager
                  </Text>
                  {rejectedRequest && (
                    <Text style={styles.rejectedNote}>
                      Last request rejected: {rejectedRequest.decisionRemarks || "Not approved"}
                    </Text>
                  )}
                </View>
              </View>
            </View>
            <TouchableOpacity
              style={styles.requestActionBtn}
              onPress={openRequestModal}
              activeOpacity={0.85}
            >
              <Send size={14} color="#ffffff" />
              <Text style={styles.requestActionBtnText}>Request Outstation</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Request Outstation Modal (Auto-fetched Date, Time & GPS; Editable Customer Name & Reason) */}
        <Modal
          visible={requestModalOpen}
          transparent
          animationType="fade"
          onRequestClose={() => !submittingReq && setRequestModalOpen(false)}
        >
          <KeyboardAvoidingView
            style={styles.modalBackdrop}
            behavior={Platform.OS === "ios" ? "padding" : undefined}
          >
            <View style={styles.reqModalCard}>
              <View style={styles.reqModalHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.reqModalTitle}>Request Outstation</Text>
                  <Text style={styles.reqModalSub}>
                    Sent to your Reporting Manager for approval
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => !submittingReq && setRequestModalOpen(false)}
                  style={styles.closeIconBtn}
                  disabled={submittingReq}
                >
                  <X size={18} color="#64748b" />
                </TouchableOpacity>
              </View>

              <ScrollView
                style={{ width: "100%" }}
                contentContainerStyle={{ gap: 12 }}
                keyboardShouldPersistTaps="handled"
              >
                {/* Auto-fetched GPS Location & Distance */}
                <View style={styles.autoGpsBox}>
                  <View style={styles.autoGpsHeader}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                      <MapPin size={13} color="#6d28d9" />
                      <Text style={styles.autoLabel}>Detected Location (Auto)</Text>
                    </View>
                    {currentDistKm != null && (
                      <Text style={styles.autoDistText}>{currentDistKm} km away</Text>
                    )}
                  </View>
                  {resolvingLoc && !resolvedGpsAddress ? (
                    <Text style={styles.autoGpsValue}>Detecting address...</Text>
                  ) : (
                    <Text style={styles.autoGpsValue}>
                      {resolvedGpsAddress ||
                        (resolvedCoords
                          ? `${Number(resolvedCoords.lat).toFixed(4)}, ${Number(resolvedCoords.lng).toFixed(4)}`
                          : "GPS coordinates verified")}
                    </Text>
                  )}
                </View>

                {/* Auto-fetched Read-Only Date & Time */}
                <View style={styles.autoRow}>
                  <View style={styles.autoFieldBox}>
                    <Text style={styles.fieldLabel}>Outstation Date (Auto)</Text>
                    <View style={styles.readOnlyField}>
                      <Text style={styles.readOnlyFieldText}>{autoDateDisplay}</Text>
                    </View>
                  </View>
                  <View style={styles.autoFieldBox}>
                    <Text style={styles.fieldLabel}>Start Time IST (Auto)</Text>
                    <View style={styles.readOnlyField}>
                      <Text style={styles.readOnlyFieldText}>{autoTimeDisplay}</Text>
                    </View>
                  </View>
                </View>

                {/* Customer Name (Editable Required) */}
                <View>
                  <Text style={styles.fieldLabel}>Customer Name *</Text>
                  <TextInput
                    style={styles.textInput}
                    placeholder="Enter customer name"
                    placeholderTextColor="#94a3b8"
                    value={customerName}
                    onChangeText={setCustomerName}
                    maxLength={200}
                    editable={!submittingReq}
                  />
                </View>

                {/* Reason (Editable Required) */}
                <View>
                  <Text style={styles.fieldLabel}>Reason *</Text>
                  <TextInput
                    style={[styles.textInput, styles.textArea]}
                    placeholder="Enter reason for outstation visit"
                    placeholderTextColor="#94a3b8"
                    value={reason}
                    onChangeText={setReason}
                    multiline
                    maxLength={600}
                    editable={!submittingReq}
                  />
                </View>
              </ScrollView>

              <View style={styles.reqModalFooter}>
                <TouchableOpacity
                  style={styles.reqCancelBtn}
                  onPress={() => setRequestModalOpen(false)}
                  disabled={submittingReq}
                >
                  <Text style={styles.secondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.reqSubmitBtn, submittingReq && { opacity: 0.65 }]}
                  onPress={handleSubmitOutstationRequest}
                  disabled={submittingReq}
                >
                  {submittingReq ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Submit Request</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      </>
    );
  }

  const thresholdKm = outstationState?.thresholdKm || 150;
  const distKm =
    outstationState?.activeSession?.maxDistanceKm ||
    outstationState?.activeSession?.startDistanceKm ||
    0;
  const isManagerApproved = outstationState?.activeSession?.startSource === "MANAGER_APPROVED";
  const activeBadgeLabel = isManagerApproved ? "APPROVED" : `${thresholdKm}+ KM`;
  const startedAfterCutoff = Boolean(outstationState?.activeSession?.startedAfterCutoff);
  const cutoffLabel = outstationState?.cutoffLabel || "2:00 PM";
  const afterCutoffFoodLimit = outstationState?.afterCutoffFoodLimit ?? 200;

  const handleConfirmClose = async () => {
    if (closing) return;
    try {
      setClosing(true);
      const res = await expenseApi.closeOutstationStatus(coords || undefined);
      if (res?.success) {
        if (typeof onStateUpdated === "function") {
          onStateUpdated(
            res.data || {
              ...outstationState,
              isOutstationActive: false,
              shouldPromptCloseOutstation: false,
              activeSession: null,
            }
          );
        }
      } else {
        Alert.alert(
          "Could Not Close Outstation",
          res?.message || "Please check your internet connection and try again."
        );
      }
    } finally {
      setClosing(false);
    }
  };

  const handleKeepOutstation = async () => {
    setDismissedSessionId(sessionId);
    try {
      await expenseApi.dismissOutstationPrompt();
    } catch {
      // Non-fatal
    }
  };

  return (
    <>
      {showBanner && (
        <View style={[styles.banner, bannerStyle]}>
          <View style={styles.bannerLeft}>
            <View style={styles.iconBox}>
              <Navigation size={16} color="#ffffff" />
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.titleRow}>
                <View style={styles.greenDot} />
                <Text style={styles.bannerTitle}>Outstation Active</Text>
              </View>
              <Text style={styles.bannerSub} numberOfLines={2}>
                {distKm > 0 ? `${distKm} km from workplace` : "Outstation duty active"}
                {startedAfterCutoff
                  ? ` · Started after ${cutoffLabel} (Day 1 food limit: ₹${afterCutoffFoodLimit})`
                  : ""}
              </Text>
            </View>
          </View>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{activeBadgeLabel}</Text>
          </View>
        </View>
      )}

      <Modal
        visible={shouldPrompt}
        transparent
        animationType="fade"
        onRequestClose={handleKeepOutstation}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalIconWrap}>
              <MapPin size={22} color="#6d28d9" />
            </View>
            <Text style={styles.modalTitle}>Are you back at work?</Text>
            <Text style={styles.modalBody}>
              You are near your workplace right now, and your Outstation status is still ON. Would
              you like to close it?
            </Text>

            <TouchableOpacity
              style={[styles.primaryBtn, closing && { opacity: 0.65 }]}
              onPress={handleConfirmClose}
              disabled={closing}
              activeOpacity={0.85}
            >
              {closing ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Text style={styles.primaryBtnText}>Yes, Close Outstation</Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={handleKeepOutstation}
              disabled={closing}
              activeOpacity={0.8}
            >
              <Text style={styles.secondaryBtnText}>No, I'm Still Outstation</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: "#f5f3ff",
    borderWidth: 1,
    borderColor: "#ddd6fe",
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  requestCard: {
    backgroundColor: "#f5f3ff",
    borderWidth: 1,
    borderColor: "#c4b5fd",
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    gap: 10,
  },
  requestTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  requestActionBtn: {
    backgroundColor: "#6d28d9",
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  requestActionBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#ffffff",
  },
  rejectedNote: {
    fontSize: 11,
    fontWeight: "700",
    color: "#dc2626",
    marginTop: 4,
  },
  pendingBanner: {
    backgroundColor: "#eff6ff",
    borderWidth: 1,
    borderColor: "#bfdbfe",
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pendingIconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: "#2563eb",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  pendingTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#1e3a8a",
  },
  pendingSub: {
    fontSize: 11,
    fontWeight: "600",
    color: "#1d4ed8",
    marginTop: 2,
  },
  pendingBadge: {
    backgroundColor: "#dbeafe",
    borderWidth: 1,
    borderColor: "#93c5fd",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  pendingBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#1d4ed8",
  },
  bannerLeft: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    marginRight: 8,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: "#7c3aed",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  greenDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#10b981",
  },
  bannerTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#4c1d95",
  },
  bannerSub: {
    fontSize: 11,
    fontWeight: "600",
    color: "#6d28d9",
    marginTop: 2,
  },
  badge: {
    backgroundColor: "#ede9fe",
    borderWidth: 1,
    borderColor: "#c4b5fd",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#6d28d9",
  },
  countdownBanner: {
    backgroundColor: "#fffbeb",
    borderWidth: 1,
    borderColor: "#fde68a",
    borderRadius: 16,
    padding: 12,
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  countdownIconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: "#d97706",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  countdownTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#92400e",
  },
  countdownSub: {
    fontSize: 11,
    fontWeight: "600",
    color: "#b45309",
    marginTop: 2,
  },
  countdownBadge: {
    backgroundColor: "#fef3c7",
    borderWidth: 1,
    borderColor: "#fcd34d",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  countdownBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#b45309",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 360,
    backgroundColor: "#ffffff",
    borderRadius: 22,
    padding: 22,
    alignItems: "center",
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 16,
    elevation: 8,
  },
  reqModalCard: {
    width: "100%",
    maxWidth: 400,
    maxHeight: "88%",
    backgroundColor: "#ffffff",
    borderRadius: 22,
    padding: 20,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 10,
  },
  reqModalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  reqModalTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: "#0f172a",
  },
  reqModalSub: {
    fontSize: 12,
    fontWeight: "600",
    color: "#64748b",
    marginTop: 2,
  },
  closeIconBtn: {
    padding: 4,
    borderRadius: 8,
    backgroundColor: "#f1f5f9",
  },
  autoGpsBox: {
    backgroundColor: "#f5f3ff",
    borderWidth: 1,
    borderColor: "#ddd6fe",
    borderRadius: 12,
    padding: 10,
  },
  autoGpsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  autoLabel: {
    fontSize: 11,
    fontWeight: "800",
    color: "#4c1d95",
  },
  autoDistText: {
    fontSize: 11,
    fontWeight: "800",
    color: "#6d28d9",
  },
  autoGpsValue: {
    fontSize: 12,
    fontWeight: "600",
    color: "#334155",
  },
  autoRow: {
    flexDirection: "row",
    gap: 10,
  },
  autoFieldBox: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    marginBottom: 5,
  },
  readOnlyField: {
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  readOnlyFieldText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#0f172a",
  },
  textInput: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    fontWeight: "600",
    color: "#0f172a",
  },
  textArea: {
    minHeight: 74,
    textAlignVertical: "top",
  },
  reqModalFooter: {
    flexDirection: "row",
    gap: 10,
    marginTop: 16,
  },
  reqCancelBtn: {
    flex: 1,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingVertical: 12,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  reqSubmitBtn: {
    flex: 1.4,
    backgroundColor: "#6d28d9",
    paddingVertical: 12,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  modalIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: "#f5f3ff",
    borderWidth: 1,
    borderColor: "#ddd6fe",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "800",
    color: "#0f172a",
    textAlign: "center",
  },
  modalBody: {
    fontSize: 13,
    fontWeight: "500",
    color: "#475569",
    textAlign: "center",
    lineHeight: 19,
    marginTop: 8,
    marginBottom: 18,
  },
  primaryBtn: {
    width: "100%",
    backgroundColor: "#6d28d9",
    paddingVertical: 13,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#ffffff",
  },
  secondaryBtn: {
    width: "100%",
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    paddingVertical: 12,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#334155",
  },
});
