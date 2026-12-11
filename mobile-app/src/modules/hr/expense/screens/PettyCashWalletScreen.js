import * as ImagePicker from "expo-image-picker";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  Image as ImageIcon,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Wallet,
  X,
} from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import HRModuleFooter from "../../../../components/HRModuleFooter";
import { resolveProofImageUrl } from "../../../../utils/imageUrl";
import expenseApi from "../api/expenseApi";
import { getLivePhotoGeoTag } from "../api/geoTag";
import ExpenseHeader from "../components/ExpenseHeader";
import ZoomableImage from "../components/ZoomableImage";

const fmtINR = (n) => {
  const v = Math.round(Number(n) || 0);
  const abs = Math.abs(v).toLocaleString("en-IN", { maximumFractionDigits: 0 });
  return `${v < 0 ? "-₹" : "₹"}${abs}`;
};

const fmtDate = (d) => {
  if (!d) return "";
  try {
    return new Date(d).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(d).slice(0, 16);
  }
};

const notifyAlert = (title, message) => {
  if (Platform.OS === "web" && typeof window !== "undefined" && window.alert) {
    window.alert(`${title}\n\n${message}`);
  } else {
    Alert.alert(title, message);
  }
};

const classifyTransaction = (t) => {
  const cat = String(t?.transactionCategory || "").toUpperCase();
  const src = String(t?.source || "").toUpperCase();
  const type = String(t?.type || "").toUpperCase();

  if (src === "TEAM_LEAD_ADVANCE_IN") {
    return {
      kind: "ENHANCEMENT",
      badgeText: "Team Lead Advance (Received)",
      badgeBg: "#dcfce7",
      badgeColor: "#15803d",
      borderColor: "#86efac",
      cardBg: "#f0fdf4",
    };
  }

  if (src === "TEAM_LEAD_ADVANCE_OUT" || cat === "TEAM_LEAD_ADVANCE") {
    return {
      kind: "TEAM_LEAD_OUT",
      badgeText: "Team Lead Advance (Given)",
      badgeBg: "#f3e8ff",
      badgeColor: "#7e22ce",
      borderColor: "#d8b4fe",
      cardBg: "#faf5ff",
    };
  }

  if (
    cat === "ALLOCATION_ENHANCEMENT" ||
    cat === "INITIAL_ALLOCATION" ||
    src === "TOPUP" ||
    src === "TOPUP_REQUEST"
  ) {
    return {
      kind: "ENHANCEMENT",
      badgeText: src === "TOPUP_REQUEST" ? "Petty Cash Enhancement" : "Petty Cash Allocation",
      badgeBg: "#dcfce7",
      badgeColor: "#15803d",
      borderColor: "#86efac",
      cardBg: "#f0fdf4",
    };
  }

  if (src === "TEAM_LEAD_RETURN_IN") {
    return {
      kind: "ENHANCEMENT",
      badgeText: "Team Lead Return (Received)",
      badgeBg: "#dcfce7",
      badgeColor: "#15803d",
      borderColor: "#86efac",
      cardBg: "#f0fdf4",
    };
  }

  if (cat === "PETTY_CASH_RETURN" || src === "PETTY_CASH_RETURN") {
    return {
      kind: "RETURN",
      badgeText: "Petty Cash Returned",
      badgeBg: "#fee2e2",
      badgeColor: "#b91c1c",
      borderColor: "#fca5a5",
      cardBg: "#fef2f2",
    };
  }

  if (cat === "REVERSAL" || type === "REVERSAL") {
    return {
      kind: "REVERSAL",
      badgeText: "Transaction Reversal",
      badgeBg: "#fef3c7",
      badgeColor: "#b45309",
      borderColor: "#fde68a",
      cardBg: "#fffbeb",
    };
  }

  if (cat === "CLAIM_SETTLEMENT" || src === "CLAIM_PAYMENT") {
    return {
      kind: "CLAIM_SETTLEMENT",
      badgeText: "Claim Settlement",
      badgeBg: "#e0e7ff",
      badgeColor: "#4338ca",
      borderColor: "#e2e8f0",
      cardBg: "#ffffff",
    };
  }

  if (cat === "EXPENSE_DEDUCTION" || src.startsWith("CLAIM_")) {
    return {
      kind: "CLAIM_EXPENSE",
      badgeText: "Expense Claim",
      badgeBg: "#f1f5f9",
      badgeColor: "#475569",
      borderColor: "#e2e8f0",
      cardBg: "#ffffff",
    };
  }

  const isAdd = String(t?.direction || "").toUpperCase() === "CR";
  return {
    kind: "NORMAL",
    badgeText: isAdd ? "Opening Balance" : "Closing Balance",
    badgeBg: isAdd ? "#dcfce7" : "#fee2e2",
    badgeColor: isAdd ? "#15803d" : "#b91c1c",
    borderColor: isAdd ? "#86efac" : "#fca5a5",
    cardBg: "#ffffff",
  };
};

const PettyCashWalletScreen = ({ navigation, route }) => {
  const [tab, setTab] = useState(route?.params?.tab || "ledger"); // ledger | enhance_requests | return_requests
  const [wallet, setWallet] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [requests, setRequests] = useState([]);
  const [returnRequests, setReturnRequests] = useState([]);
  const [enhancedData, setEnhancedData] = useState(null);
  const [advanceProviders, setAdvanceProviders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Request Enhancement modal (create or edit PENDING)
  const [reqModal, setReqModal] = useState(false);
  const [editingRequest, setEditingRequest] = useState(null);
  const [reqProviderType, setReqProviderType] = useState("COMPANY"); // COMPANY | TEAM_LEAD
  const [reqProviderId, setReqProviderId] = useState("");
  const [reqAmount, setReqAmount] = useState("");
  const [reqReason, setReqReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [acceptingId, setAcceptingId] = useState(null);
  const [deletingRequestId, setDeletingRequestId] = useState(null);

  // Return Request modal + confirmation dialog (create or edit PENDING)
  const [retModal, setRetModal] = useState(false);
  const [editingReturnRequest, setEditingReturnRequest] = useState(null);
  const [retEnhancedCredit, setRetEnhancedCredit] = useState(null);
  const [retConfirmVisible, setRetConfirmVisible] = useState(false);
  const [retRecipientType, setRetRecipientType] = useState("COMPANY"); // COMPANY | TEAM_LEAD
  const [retRecipientId, setRetRecipientId] = useState("");
  const [retAmount, setRetAmount] = useState("");
  const [retRemarks, setRetRemarks] = useState("");
  const [retProofs, setRetProofs] = useState([]); // [{ localId, uri, url, name, isUploading, uploadFailed }]
  const [retUploadingProof, setRetUploadingProof] = useState(false);
  const [retSubmitting, setRetSubmitting] = useState(false);
  const [deletingReturnId, setDeletingReturnId] = useState(null);
  const [photoPreviewModal, setPhotoPreviewModal] = useState({ visible: false, uri: "", title: "" });
  const [requestDetailModal, setRequestDetailModal] = useState(null); // { kind: 'ENHANCE' | 'RETURN', item }

  const load = useCallback(async (page = 1, showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      const [wRes, tRes, rRes, retRes, provRes, enhRes] = await Promise.all([
        expenseApi.getMyPettyCashWallet(),
        expenseApi.getMyPettyCashTransactions({ page, limit: 15 }),
        expenseApi.getMyPettyCashRequests(),
        expenseApi.getMyPettyCashReturnRequests(),
        expenseApi.getPettyCashAdvanceProviders(),
        expenseApi.getMyEnhancedPettyCash(),
      ]);
      if (wRes.success) setWallet(wRes.data);
      if (tRes.success) {
        setTransactions(tRes.data || []);
        setPagination(tRes.pagination || { page: 1, pages: 1, total: 0 });
      }
      if (rRes.success) setRequests(rRes.data || []);
      if (retRes.success) setReturnRequests(retRes.data || []);
      if (provRes.success) setAdvanceProviders(Array.isArray(provRes.data) ? provRes.data : []);
      if (enhRes.success) setEnhancedData(enhRes.data || null);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(1, true);
  }, [load]);

  useEffect(() => {
    if (route?.params?.tab) {
      setTab(route.params.tab);
      load(1, false);
    }
  }, [route?.params?.tab, route?.params?.timestamp, load]);

  const openEnhanceModal = () => {
    setEditingRequest(null);
    setReqProviderType("COMPANY");
    setReqProviderId(advanceProviders.length === 1 ? String(advanceProviders[0]._id) : "");
    setReqAmount("");
    setReqReason("");
    setReqModal(true);
  };

  const openEditEnhanceModal = (r) => {
    setEditingRequest(r);
    const pType = r.providerType === "TEAM_LEAD" ? "TEAM_LEAD" : "COMPANY";
    setReqProviderType(pType);
    const pId = r.providerEmployee?._id || r.providerEmployeeId || "";
    setReqProviderId(pType === "TEAM_LEAD" ? String(pId) : (advanceProviders.length === 1 ? String(advanceProviders[0]._id) : ""));
    setReqAmount(String(r.requestedAmount ?? ""));
    setReqReason(String(r.reason || ""));
    setReqModal(true);
  };

  const handleDeleteRequest = (r) => {
    const runDelete = async () => {
      setDeletingRequestId(r._id);
      try {
        const res = await expenseApi.deletePettyCashRequest(r._id);
        if (res.success) {
          notifyAlert("Enhancement Request Deleted", "Your pending enhancement request has been deleted.");
          load(1, false);
        } else {
          notifyAlert("Delete Failed", res.message || "Unable to delete enhancement request.");
        }
      } finally {
        setDeletingRequestId(null);
      }
    };

    const msg = `Delete this pending enhancement request of ${fmtINR(r.requestedAmount)}?`;
    if (Platform.OS === "web" && typeof window !== "undefined" && window.confirm) {
      if (window.confirm(msg)) runDelete();
    } else {
      Alert.alert("Delete Enhancement Request", msg, [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: runDelete },
      ]);
    }
  };

  const handleCreateRequest = async () => {
    if (reqProviderType === "TEAM_LEAD" && !reqProviderId) {
      notifyAlert("Team Lead Required", "Please select a Team Lead to request the petty cash advance from.");
      return;
    }
    const amt = Number(reqAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notifyAlert("Invalid Amount", "Please enter an amount greater than zero.");
      return;
    }
    if (!reqReason || reqReason.trim().length < 5) {
      notifyAlert("Reason Required", "Please provide a reason (at least 5 characters), such as an upcoming outstation tour.");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        amount: amt,
        reason: reqReason.trim(),
        providerType: reqProviderType,
        ...(reqProviderType === "TEAM_LEAD" ? { providerEmployeeId: reqProviderId } : {}),
      };
      const isEditing = Boolean(editingRequest?._id);
      const res = isEditing
        ? await expenseApi.updatePettyCashRequest(editingRequest._id, payload)
        : await expenseApi.createPettyCashRequest(payload);
      if (res.success) {
        const pickedTL = advanceProviders.find((p) => String(p._id) === String(reqProviderId));
        setReqModal(false);
        setEditingRequest(null);
        setReqAmount("");
        setReqReason("");
        setReqProviderType("COMPANY");
        setReqProviderId("");
        notifyAlert(
          isEditing ? "Enhancement Request Updated" : "Enhancement Request Submitted",
          isEditing
            ? "Your pending enhancement request has been updated."
            : reqProviderType === "TEAM_LEAD"
              ? `Your petty cash advance request has been sent to ${pickedTL?.name || "the selected Team Lead"}.`
              : "Your petty cash enhancement request has been submitted for approval."
        );
        load(1, false);
      } else {
        notifyAlert(isEditing ? "Update Failed" : "Request Failed", res.message || "Unable to submit request.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptAdvance = (r) => {
    const tlName = r.providerEmployee?.name || r.providerEmployeeName || "Team Lead";
    const amtText = fmtINR(r.approvedAmount || r.requestedAmount);
    const runAccept = async () => {
      setAcceptingId(r._id);
      try {
        const res = await expenseApi.acceptPettyCashRequest(r._id);
        if (res.success) {
          notifyAlert(
            "Advance Accepted",
            `${amtText} has been deducted from ${tlName} and added to your Petty Cash Wallet.`
          );
          load(1, false);
        } else {
          notifyAlert("Unable to Accept", res.message || "Could not complete advance transfer.");
        }
      } finally {
        setAcceptingId(null);
      }
    };

    if (Platform.OS === "web" && typeof window !== "undefined" && window.confirm) {
      if (window.confirm(`Accept ${amtText} petty cash advance from ${tlName}?\n\nThis will add ${amtText} to your wallet and deduct it from ${tlName}.`)) {
        runAccept();
      }
    } else {
      Alert.alert(
        "Accept Petty Cash Advance",
        `Confirm receiving ${amtText} from ${tlName}?\n\n${amtText} will be deducted from ${tlName} and credited to your Petty Cash Wallet.`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Accept Advance", onPress: runAccept },
        ]
      );
    }
  };

  const currentBalance = Number(wallet?.balance || 0);
  const currentBaseLimit = Number(wallet?.baseLimit || 0);
  const excessAboveBase = Math.max(0, Number((currentBalance - currentBaseLimit).toFixed(2)));
  const availableForReturn = Number(
    wallet?.availableForReturn !== undefined
      ? wallet.availableForReturn
      : excessAboveBase
  );
  const effectiveAvailableForReturn = editingReturnRequest
    ? Math.min(
        excessAboveBase,
        Number((availableForReturn + Number(editingReturnRequest.requestedAmount || 0)).toFixed(2))
      )
    : availableForReturn;
  const isNegative = Boolean(wallet?.negative || currentBalance < 0);

  const getCreditUnpaidPenalty = (c) => {
    if (!c) return 0;
    if (c.unpaidPenalty !== undefined && c.unpaidPenalty !== null) return Number(c.unpaidPenalty || 0);
    return Math.max(0, Number(c.totalPenalty || 0) - Number(c.penaltyPaid || 0));
  };

  const getCreditTotalReturnable = (c) => {
    if (!c) return 0;
    if (c.totalReturnableAmount !== undefined && c.totalReturnableAmount !== null) {
      return Number(c.totalReturnableAmount || 0);
    }
    return Number(c.outstandingAmount || 0) + getCreditUnpaidPenalty(c);
  };

  const openEditReturnModal = (r) => {
    setEditingReturnRequest(r);
    const linkedCredit = r.enhancedCreditId
      ? (enhancedData?.credits || []).find((c) => String(c._id) === String(r.enhancedCreditId)) || null
      : null;
    setRetEnhancedCredit(linkedCredit);
    const rType = r.recipientType === "TEAM_LEAD" ? "TEAM_LEAD" : "COMPANY";
    setRetRecipientType(rType);
    const rId = r.recipientEmployee?._id || r.recipientEmployeeId || "";
    setRetRecipientId(rType === "TEAM_LEAD" ? String(rId) : (advanceProviders.length === 1 ? String(advanceProviders[0]._id) : ""));
    setRetAmount(String(linkedCredit ? (getCreditTotalReturnable(linkedCredit) || r.requestedAmount || "") : (r.requestedAmount ?? "")));
    setRetRemarks(String(r.remarks || r.employeeRemarks || r.reason || ""));
    const existingProofs = (Array.isArray(r.attachments) ? r.attachments : [])
      .map((att, idx) => {
        const rawUrl = typeof att === "string" ? att : (att?.url || att?.uri || "");
        if (!rawUrl) return null;
        return {
          localId: `existing_ret_${r._id}_${idx}`,
          uri: resolveProofImageUrl(rawUrl) || rawUrl,
          url: rawUrl,
          name: `ReturnProof_${idx + 1}.jpg`,
          isUploading: false,
          uploadFailed: false,
        };
      })
      .filter(Boolean);
    setRetProofs(existingProofs);
    setRetConfirmVisible(false);
    setRetModal(true);
  };

  const handleDeleteReturnRequest = (r) => {
    const runDelete = async () => {
      setDeletingReturnId(r._id);
      try {
        const res = await expenseApi.deletePettyCashReturnRequest(r._id);
        if (res.success) {
          notifyAlert("Return Request Deleted", "Your pending return request has been deleted.");
          load(1, false);
        } else {
          notifyAlert("Delete Failed", res.message || "Unable to delete return request.");
        }
      } finally {
        setDeletingReturnId(null);
      }
    };

    const msg = `Delete this pending return request of ${fmtINR(r.requestedAmount)}?`;
    if (Platform.OS === "web" && typeof window !== "undefined" && window.confirm) {
      if (window.confirm(msg)) runDelete();
    } else {
      Alert.alert("Delete Return Request", msg, [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: runDelete },
      ]);
    }
  };

  const MAX_RETURN_PROOF_IMAGES = 5;

  const handlePickReturnProof = async (useCamera = false) => {
    try {
      const remainingSlots = Math.max(0, MAX_RETURN_PROOF_IMAGES - retProofs.length);
      if (remainingSlots <= 0) {
        notifyAlert("Image Limit Reached", `You can upload or capture a maximum of ${MAX_RETURN_PROOF_IMAGES} proof images.`);
        return;
      }

      let result;
      if (useCamera) {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== "granted") {
          Alert.alert(
            "Permission Required",
            "Camera permission is required to capture proof photos.",
            [
              { text: "Cancel", style: "cancel" },
              { text: "Open Settings", onPress: () => Linking.openSettings().catch(() => {}) },
            ]
          );
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          quality: 0.6,
          base64: true,
        });
      } else {
        // Android system Photo Picker requires no runtime media library permissions
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          quality: 0.6,
          allowsMultipleSelection: true,
          selectionLimit: remainingSlots,
          base64: true,
        });
      }

      if (result.canceled || !result.assets || !result.assets.length) return;

      const selectedAssets = result.assets.slice(0, remainingSlots);
      if (result.assets.length > remainingSlots) {
        notifyAlert(
          "Image Limit Reached",
          `Only up to ${MAX_RETURN_PROOF_IMAGES} proof images are allowed. Extra images were skipped.`
        );
      }

      // Geo-tag captured & gallery-uploaded return proof photos (stamped on the image by the server on upload)
      const geoTag = await getLivePhotoGeoTag();
      if (!geoTag) return;

      setRetUploadingProof(true);
      for (const asset of selectedAssets) {
        const localId = `ret_proof_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const fileName = asset.fileName || `ReturnProof_${Date.now()}.jpg`;
        const newFile = {
          localId,
          uri: asset.uri,
          url: "",
          name: fileName,
          type: asset.mimeType || "image/jpeg",
          isUploading: true,
          uploadFailed: false,
          geoTag,
        };
        setRetProofs((prev) => [...prev, newFile]);

        try {
          const upRes = await expenseApi.uploadFile(
            {
              uri: asset.uri,
              name: fileName,
              type: asset.mimeType || "image/jpeg",
              file: asset.file,
              base64: asset.base64,
              geoTag,
            },
            null,
            "receipt"
          );
          const uploadedUrl = upRes?.data?.url || upRes?.url || "";
          if (upRes?.success && uploadedUrl) {
            const finalPreviewUri = resolveProofImageUrl(uploadedUrl) || uploadedUrl;
            setRetProofs((prev) =>
              prev.map((p) =>
                p.localId === localId ? { ...p, url: uploadedUrl, uri: finalPreviewUri, isUploading: false } : p
              )
            );
          } else {
            setRetProofs((prev) =>
              prev.map((p) =>
                p.localId === localId ? { ...p, isUploading: false, uploadFailed: true } : p
              )
            );
            notifyAlert("Upload Failed", upRes?.message || "Could not upload proof photo.");
          }
        } catch {
          setRetProofs((prev) =>
            prev.map((p) =>
              p.localId === localId ? { ...p, isUploading: false, uploadFailed: true } : p
            )
          );
        }
      }
    } finally {
      setRetUploadingProof(false);
    }
  };

  const handleRemoveReturnProof = (localId) => {
    setRetProofs((prev) => prev.filter((p) => p.localId !== localId));
  };

  const openEnhancedReturnModal = async (credit) => {
    const applyCredit = (cObj) => {
      const principalAmt = Number(cObj?.outstandingAmount || 0);
      const penaltyAmt = getCreditUnpaidPenalty(cObj);
      const exactAmt = getCreditTotalReturnable(cObj);
      setRetEnhancedCredit(cObj);
      setRetAmount(String(exactAmt || ""));
      setRetRemarks(
        penaltyAmt > 0
          ? `Returning complete Enhanced Petty Cash (${fmtINR(principalAmt)}) + Penalty (${fmtINR(penaltyAmt)}) = ${fmtINR(exactAmt)}`
          : `Returning complete Enhanced Petty Cash of ${fmtINR(exactAmt)}`
      );
    };
    setEditingReturnRequest(null);
    setRetConfirmVisible(false);
    setRetRecipientType("COMPANY");
    setRetRecipientId("");
    setRetProofs([]);
    applyCredit(credit);
    setRetModal(true);

    // Auto-fetch latest enhanced + penalty total from server so the displayed amount is always up-to-date
    try {
      const freshRes = await expenseApi.getMyEnhancedPettyCash();
      if (freshRes?.success && freshRes?.data) {
        setEnhancedData(freshRes.data);
        const latestCredit = (freshRes.data.credits || []).find((c) => String(c._id) === String(credit?._id));
        if (latestCredit && latestCredit.status !== "RETURNED" && latestCredit.status !== "REVERSED") {
          applyCredit(latestCredit);
        }
      }
    } catch (_) {}
  };

  const handleValidateReturnAndConfirm = () => {
    const isCompanyEnhanced = Boolean(retEnhancedCredit) && retRecipientType === "COMPANY";
    if (!isCompanyEnhanced) {
      if (retRecipientType === "TEAM_LEAD" && !retRecipientId) {
        notifyAlert("Team Lead Required", "Please select a Team Lead to return petty cash to.");
        return;
      }
    }
    const amt = Number(retAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notifyAlert("Invalid Return Amount", "Please enter a valid return amount greater than zero.");
      return;
    }
    if (isCompanyEnhanced) {
      const principalAmt = Number(retEnhancedCredit.outstandingAmount || 0);
      const penaltyAmt = getCreditUnpaidPenalty(retEnhancedCredit);
      const requiredAmt = getCreditTotalReturnable(retEnhancedCredit);
      if (Math.round(amt * 100) !== Math.round(requiredAmt * 100)) {
        notifyAlert(
          "Complete Return Required",
          penaltyAmt > 0
            ? `You must return the complete Enhanced Petty Cash (${fmtINR(principalAmt)}) + Total Penalty (${fmtINR(penaltyAmt)}) = ${fmtINR(requiredAmt)}.`
            : `You must return the complete outstanding enhanced amount (${fmtINR(requiredAmt)}).`
        );
        return;
      }
    }
    if (!retRemarks || retRemarks.trim().length < 3) {
      notifyAlert("Remark Required", "Please enter a remark for returning petty cash (at least 3 characters).");
      return;
    }
    if (retUploadingProof || retProofs.some((p) => p.isUploading)) {
      notifyAlert("Uploading Proof", "Please wait until proof photo upload finishes.");
      return;
    }
    const uploadedAttachments = retProofs.filter((p) => p.url && !p.uploadFailed);
    if (uploadedAttachments.length === 0) {
      notifyAlert("Payment Proof Required", "Please upload or capture at least one payment proof photo.");
      return;
    }
    setRetConfirmVisible(true);
  };

  const handleConfirmReturnSubmit = async () => {
    const amt = Number(retAmount);
    const uploadedAttachments = retProofs
      .filter((p) => p.url && !p.uploadFailed)
      .map((p) => p.url);
    if (uploadedAttachments.length === 0) {
      setRetConfirmVisible(false);
      notifyAlert("Payment Proof Required", "Please upload or capture at least one payment proof photo.");
      return;
    }
    setRetSubmitting(true);
    try {
      const isCompanyEnhanced = Boolean(retEnhancedCredit) && retRecipientType === "COMPANY";
      const pickedTL = advanceProviders.find((p) => String(p._id) === String(retRecipientId));
      const payload = {
        amount: amt,
        requestedAmount: amt,
        remarks: retRemarks.trim(),
        reason: retRemarks.trim(),
        attachments: uploadedAttachments,
        recipientType: isCompanyEnhanced ? "COMPANY" : retRecipientType,
        ...(isCompanyEnhanced ? { enhancedCreditId: retEnhancedCredit._id } : {}),
        ...(!isCompanyEnhanced && retRecipientType === "TEAM_LEAD" ? { recipientEmployeeId: retRecipientId } : {}),
      };
      const isEditing = Boolean(editingReturnRequest?._id);
      const res = isEditing
        ? await expenseApi.updatePettyCashReturnRequest(editingReturnRequest._id, payload)
        : await expenseApi.createPettyCashReturnRequest(payload);
      if (res.success) {
        const wasEnh = isCompanyEnhanced;
        setRetConfirmVisible(false);
        setRetModal(false);
        setEditingReturnRequest(null);
        setRetEnhancedCredit(null);
        setRetRecipientType("COMPANY");
        setRetRecipientId("");
        setRetAmount("");
        setRetRemarks("");
        setRetProofs([]);
        notifyAlert(
          isEditing ? "Return Request Updated" : "Return Request Submitted",
          wasEnh
            ? "Your Enhanced Petty Cash Return Request has been submitted to Accounts. No daily penalty applies while pending with Accounts."
            : isEditing
              ? "Your pending Petty Cash Return Request has been updated."
              : retRecipientType === "TEAM_LEAD"
                ? `Your Petty Cash Return Request has been sent to ${pickedTL?.name || "the selected Team Lead"}. Once accepted, the amount will transfer to their petty cash.`
                : "Your Petty Cash Return Request has been submitted to Accounts. Your Petty Cash Balance will update once Accounts approves the return."
        );
        load(1, false);
      } else {
        setRetConfirmVisible(false);
        notifyAlert(isEditing ? "Update Failed" : "Submission Failed", res.message || "Unable to submit return request.");
      }
    } finally {
      setRetSubmitting(false);
    }
  };

  const pendingEnhanceCount = requests.filter((r) => r.status === "PENDING").length;
  const awaitingAcceptCount = requests.filter((r) => r.status === "AWAITING_EMPLOYEE_ACCEPTANCE").length;
  const pendingReturnCount = returnRequests.filter((r) => r.status === "PENDING").length;

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right"]}>
      <ExpenseHeader
        title="Petty Cash Wallet"
        subtitle={wallet?.enabled ? "Active Petty Cash Account" : "Petty Cash Allocation & Balance"}
        navigation={navigation}
      />

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              load(1, false);
            }}
          />
        }
      >
        {/* Petty Cash Balance Card (with Base Limit shown inside) */}
        <View style={styles.dualCardsContainer}>
          <View style={[styles.balanceCard, isNegative && styles.balanceCardNegative]}>
            <View style={styles.balanceHeader}>
              <View style={styles.balanceTitleRow}>
                <Wallet size={18} color="#ffffff" />
                <Text style={styles.balanceLabel}>Petty Cash Balance</Text>
              </View>
              {isNegative ? (
                <View style={styles.negBadge}>
                  <AlertTriangle size={12} color="#fecaca" />
                  <Text style={styles.negBadgeText}>NEGATIVE</Text>
                </View>
              ) : (
                <View
                  style={[
                    styles.statusBadge,
                    !wallet?.enabled && { backgroundColor: "rgba(255,255,255,0.18)" },
                  ]}
                >
                  <Text style={styles.statusBadgeText}>
                    {wallet?.enabled ? "ACTIVE" : "INACTIVE"}
                  </Text>
                </View>
              )}
            </View>

            <Text style={styles.balanceValue}>
              {loading && !wallet ? "…" : fmtINR(currentBalance)}
            </Text>

            <Text style={styles.inlineBaseLimitText}>
              Base Limit: {loading && !wallet ? "…" : fmtINR(currentBaseLimit)}
            </Text>

            {isNegative ? (
              <Text style={styles.negHint}>
                Your available balance is negative because submitted claims exceeded cash on hand. You can still submit valid claims.
              </Text>
            ) : (
              <Text style={styles.balCaption}>
                Actual available balance after claim deductions, settlements, enhancements & returns.
              </Text>
            )}

            {/* Action Buttons: Enhance Request & Return Request */}
            <View style={styles.actionBtnRow}>
              <TouchableOpacity
                style={styles.enhanceActionBtn}
                onPress={openEnhanceModal}
                activeOpacity={0.85}
              >
                <View style={styles.enhanceIconCircle}>
                  <Plus size={15} color="#4338ca" />
                </View>
                <View style={styles.actionTextCol}>
                  <Text style={styles.enhanceActionBtnText}>
                    Enhance Request
                  </Text>
                </View>
              </TouchableOpacity>

              {(() => {
                const enhCredits = enhancedData?.credits || [];
                const dueEnhanced =
                  enhCredits.find(
                    (c) =>
                      c.status === "RETURN_DUE" &&
                      getCreditTotalReturnable(c) > 0
                  ) || null;
                return (
              <TouchableOpacity
                style={styles.returnActionBtn}
                onPress={() => {
                  if (dueEnhanced) {
                    openEnhancedReturnModal(dueEnhanced);
                    return;
                  }
                  setEditingReturnRequest(null);
                  setRetEnhancedCredit(null);
                  setRetRecipientType("COMPANY");
                  setRetRecipientId(advanceProviders.length === 1 ? String(advanceProviders[0]._id) : "");
                  setRetAmount(availableForReturn > 0 ? String(Math.round(availableForReturn)) : "");
                  setRetRemarks("");
                  setRetProofs([]);
                  setRetConfirmVisible(false);
                  setRetModal(true);
                }}
                activeOpacity={0.85}
              >
                <View style={styles.returnIconCircle}>
                  <CornerUpLeft size={15} color="#b91c1c" />
                </View>
                <View style={styles.actionTextCol}>
                  <Text style={styles.returnActionBtnText}>
                    Return Request
                  </Text>
                </View>
              </TouchableOpacity>
                );
              })()}
            </View>
          </View>
        </View>

        {/* Action Required Banner: Team Lead Advance Awaiting Employee Acceptance */}
        {awaitingAcceptCount > 0 && (
          <TouchableOpacity
            style={styles.acceptBanner}
            activeOpacity={0.85}
            onPress={() => setTab("enhance_requests")}
          >
            <CheckCircle2 size={18} color="#059669" />
            <View style={{ flex: 1 }}>
              <Text style={styles.acceptBannerTitle}>
                {awaitingAcceptCount} Petty Cash Advance{awaitingAcceptCount > 1 ? "s" : ""} Ready to Accept
              </Text>
              <Text style={styles.acceptBannerSub}>
                Tap to review proof and accept so the amount is added to your wallet.
              </Text>
            </View>
            <ChevronRight size={16} color="#059669" />
          </TouchableOpacity>
        )}

        {/* Pending Requests Banner if any */}
        {(pendingEnhanceCount > 0 || pendingReturnCount > 0) && (
          <View style={styles.pendingBanner}>
            <View style={{ flex: 1 }}>
              <Text style={styles.pendingBannerTitle}>Pending Requests</Text>
              <Text style={styles.pendingBannerSub}>
                {pendingEnhanceCount > 0 ? `${pendingEnhanceCount} Enhancement Request(s)` : ""}
                {pendingEnhanceCount > 0 && pendingReturnCount > 0 ? " • " : ""}
                {pendingReturnCount > 0
                  ? `${pendingReturnCount} Return Request(s)${wallet?.reservedReturn ? ` (${fmtINR(wallet.reservedReturn)} reserved)` : ""}`
                  : ""}
              </Text>
            </View>
          </View>
        )}

        {/* Sub-tabs: Transaction Ledger | Enhanced & Penalty | Enhancement Requests | Return Requests */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }} contentContainerStyle={{ gap: 6 }}>
          <TouchableOpacity
            style={[styles.tabBtn, { flex: 0, paddingHorizontal: 12 }, tab === "ledger" && styles.tabBtnActive]}
            onPress={() => setTab("ledger")}
          >
            <Text style={[styles.tabText, tab === "ledger" && styles.tabTextActive]}>
              Ledger ({pagination.total || 0})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, { flex: 0, paddingHorizontal: 12 }, tab === "enhanced" && styles.tabBtnActive]}
            onPress={() => setTab("enhanced")}
          >
            <Text style={[styles.tabText, tab === "enhanced" && styles.tabTextActive]}>
              Enhanced ({(enhancedData?.activeCredits || (enhancedData?.credits || []).filter((c) => c.status !== "RETURNED" && c.status !== "REVERSED")).length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, { flex: 0, paddingHorizontal: 12 }, tab === "enhance_requests" && styles.tabBtnActive]}
            onPress={() => setTab("enhance_requests")}
          >
            <Text style={[styles.tabText, tab === "enhance_requests" && styles.tabTextActive]}>
              Requests ({requests.length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, { flex: 0, paddingHorizontal: 12 }, tab === "return_requests" && styles.tabBtnActive]}
            onPress={() => setTab("return_requests")}
          >
            <Text style={[styles.tabText, tab === "return_requests" && styles.tabTextActive]}>
              Returns ({returnRequests.length})
            </Text>
          </TouchableOpacity>
        </ScrollView>

        {tab === "enhanced" && (
          <View style={{ gap: 10 }}>
            <View style={{ backgroundColor: "#ffffff", borderRadius: 14, padding: 12, borderWidth: 1, borderColor: "#e2e8f0" }}>
              <Text style={{ fontSize: 13, fontWeight: "800", color: "#0f172a", marginBottom: 8 }}>
                Enhanced Petty Cash & Penalty Summary
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {[
                  { label: "Normal Limit", val: fmtINR(enhancedData?.normalAllowablePettyCash ?? currentBaseLimit), color: "#0f172a" },
                  { label: "Current Balance", val: fmtINR(enhancedData?.currentPettyCashBalance ?? currentBalance), color: (enhancedData?.currentPettyCashBalance ?? currentBalance) < 0 ? "#dc2626" : "#059669" },
                  { label: "Enhanced Received", val: fmtINR(enhancedData?.enhancedReceived || 0), color: "#4f46e5" },
                  { label: "Outstanding Enhanced", val: fmtINR(enhancedData?.enhancedOutstanding || 0), color: "#d97706" },
                  { label: "Enhanced Returned", val: fmtINR(enhancedData?.enhancedReturned || 0), color: "#0d9488" },
                  { label: "Total Penalty (10%/d)", val: fmtINR(enhancedData?.totalPenalty || 0), color: (enhancedData?.totalPenalty || 0) > 0 ? "#dc2626" : "#64748b" },
                  ...((enhancedData?.totalReturnableWithPenalty || 0) > 0
                    ? [{
                        label: "Total Returnable (Incl. Penalty)",
                        val: fmtINR(enhancedData?.totalReturnableWithPenalty || 0),
                        color: "#b91c1c",
                        full: true,
                      }]
                    : []),
                ].map((box) => (
                  <View key={box.label} style={{ width: box.full ? "100%" : "48%", backgroundColor: box.full ? "#fef2f2" : "#f8fafc", borderRadius: 10, padding: 8, borderWidth: 1, borderColor: box.full ? "#fecaca" : "#e2e8f0" }}>
                    <Text style={{ fontSize: 10, fontWeight: "700", color: box.full ? "#991b1b" : "#64748b" }}>{box.label}</Text>
                    <Text style={{ fontSize: 14, fontWeight: "900", color: box.color, marginTop: 2 }}>{box.val}</Text>
                  </View>
                ))}
              </View>
            </View>

            {(() => {
              const activeEnhCredits = enhancedData?.activeCredits
                || (enhancedData?.credits || []).filter((c) => c.status !== "RETURNED" && c.status !== "REVERSED");
              if (activeEnhCredits.length === 0) {
                return (
                  <View style={styles.emptyBox}>
                    <Wallet size={30} color="#cbd5e1" />
                    <Text style={styles.emptyTitle}>No Active Enhanced Petty Cash</Text>
                    <Text style={styles.emptySub}>
                      {(enhancedData?.returnHistory || []).length > 0
                        ? "All enhanced petty cash and penalties have been returned and cleared."
                        : "Enhanced petty cash credits, return deadlines, defer status, and daily penalties will appear here."}
                    </Text>
                  </View>
                );
              }
              return activeEnhCredits.map((c) => {
                const statusMap = {
                  AWAITING_LODGING_DECISION: { label: "Decide on Next Lodging Claim", bg: "#fef3c7", color: "#b45309" },
                  RETURN_AWAITING_CLAIM_PAYMENT: { label: "Return Scheduled (Awaiting Claim Paid)", bg: "#e0e7ff", color: "#3730a3" },
                  DEFER_PENDING_RM: { label: "Defer Pending Reporting Manager", bg: "#f3e8ff", color: "#7c3aed" },
                  DEFERRED: { label: "Deferred (Prompted on Next Lodging)", bg: "#ede9fe", color: "#5b21b6" },
                  RETURN_DUE: { label: "Return Due (2-Day Deadline)", bg: "#fee2e2", color: "#b91c1c" },
                  RETURN_REQUEST_PENDING_ACCOUNTS: { label: "Pending Accounts (Penalty Paused)", bg: "#cffafe", color: "#0e7490" },
                  RETURNED: { label: "Fully Returned", bg: "#d1fae5", color: "#065f46" },
                };
                const sm = statusMap[c.status] || { label: c.status, bg: "#f1f5f9", color: "#334155" };
                const unpaidPenalty = getCreditUnpaidPenalty(c);
                const totalReturnable = getCreditTotalReturnable(c);
                const canReturnNow = totalReturnable > 0 && c.status !== "RETURNED" && c.status !== "REVERSED" && c.status !== "RETURN_REQUEST_PENDING_ACCOUNTS";
                const isOverdue = c.status === "RETURN_DUE" && c.returnDeadlineAt && new Date(c.returnDeadlineAt).getTime() < Date.now();
                const userChoice = c.decision?.lastChoice
                  || (c.status === "RETURN_AWAITING_CLAIM_PAYMENT" ? "RETURN" : null)
                  || (c.status === "DEFER_PENDING_RM" || c.status === "DEFERRED" ? "DEFER" : null);
                return (
                  <View key={String(c._id)} style={{ backgroundColor: "#ffffff", borderRadius: 14, padding: 12, borderWidth: 1, borderColor: isOverdue ? "#fca5a5" : "#e2e8f0" }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                      <Text style={{ fontSize: 15, fontWeight: "900", color: "#0f172a" }}>
                        {fmtINR(c.creditedAmount)}
                      </Text>
                      <View style={{ backgroundColor: sm.bg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }}>
                        <Text style={{ fontSize: 10, fontWeight: "800", color: sm.color }}>{sm.label}</Text>
                      </View>
                    </View>

                    {/* Clearly show what the employee chose (RETURN vs DEFER) */}
                    {userChoice ? (
                      <View
                        style={{
                          backgroundColor: userChoice === "RETURN" ? "#ecfdf5" : "#eef2ff",
                          borderWidth: 1,
                          borderColor: userChoice === "RETURN" ? "#a7f3d0" : "#c7d2fe",
                          borderRadius: 10,
                          paddingHorizontal: 9,
                          paddingVertical: 6,
                          marginBottom: 6,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "800", color: userChoice === "RETURN" ? "#065f46" : "#3730a3" }}>
                          Your Choice: {userChoice === "RETURN" ? "RETURN" : "DEFER"}
                          {c.decision?.lodgingClaimNumber ? ` (Claim #${c.decision.lodgingClaimNumber})` : ""}
                        </Text>
                        <Text style={{ fontSize: 10.5, color: userChoice === "RETURN" ? "#047857" : "#4338ca", marginTop: 2 }}>
                          {userChoice === "RETURN"
                            ? "You chose to Return this enhanced amount to the company. You can submit the return anytime — even if your balance goes below Base Limit or negative."
                            : c.status === "DEFER_PENDING_RM"
                              ? "You chose to Defer. Waiting for Reporting Manager approval."
                              : c.status === "DEFERRED"
                                ? "You chose to Defer and your Reporting Manager approved it. You will be asked again on your next Lodging Claim."
                                : c.deadlineTrigger === "DEFER_REJECTED"
                                  ? "You chose to Defer, but your Reporting Manager rejected it — full return is now due within 2 days."
                                  : "You chose to Defer this enhanced return."}
                        </Text>
                        {c.decision?.decidedAt ? (
                          <Text style={{ fontSize: 10, color: "#64748b", marginTop: 2 }}>
                            Decided on: {fmtDate(c.decision.decidedAt)}
                            {c.decision?.reason ? ` • Reason: ${c.decision.reason}` : ""}
                          </Text>
                        ) : null}
                      </View>
                    ) : c.status === "AWAITING_LODGING_DECISION" ? (
                      <View
                        style={{
                          backgroundColor: "#fffbeb",
                          borderWidth: 1,
                          borderColor: "#fde68a",
                          borderRadius: 10,
                          paddingHorizontal: 9,
                          paddingVertical: 6,
                          marginBottom: 6,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "800", color: "#92400e" }}>
                          Your Choice: Pending (Return or Defer)
                        </Text>
                        <Text style={{ fontSize: 10.5, color: "#b45309", marginTop: 2 }}>
                          You will be prompted to choose Return or Defer when submitting your next Lodging Claim — or you can return it right now below.
                        </Text>
                      </View>
                    ) : null}

                    <Text style={{ fontSize: 11, color: "#64748b" }}>Credited: {fmtDate(c.creditedAt)}</Text>
                    <Text style={{ fontSize: 11, color: "#0f172a", marginTop: 2 }}>
                      Outstanding Enhanced: <Text style={{ fontWeight: "800" }}>{fmtINR(c.outstandingAmount)}</Text> • Returned: <Text style={{ fontWeight: "800" }}>{fmtINR(c.returnedAmount)}</Text>
                    </Text>
                    {c.returnDeadlineAt && (
                      <Text style={{ fontSize: 11, fontWeight: "700", color: isOverdue ? "#dc2626" : "#b45309", marginTop: 3 }}>
                        Return Deadline: {fmtDate(c.returnDeadlineAt)}{isOverdue ? " (OVERDUE)" : ""}
                      </Text>
                    )}
                    {c.totalPenalty > 0 && (
                      <Text style={{ fontSize: 11, fontWeight: "800", color: "#dc2626", marginTop: 3 }}>
                        Accumulated Daily Penalty: {fmtINR(c.totalPenalty)}
                        {Number(c.penaltyPaid || 0) > 0 ? ` (Paid: ${fmtINR(c.penaltyPaid)} • Unpaid: ${fmtINR(unpaidPenalty)})` : ""}
                      </Text>
                    )}
                    {unpaidPenalty > 0 && c.status !== "RETURNED" && (
                      <View style={{ backgroundColor: "#fef2f2", borderWidth: 1, borderColor: "#fecaca", borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, marginTop: 5 }}>
                        <Text style={{ fontSize: 11.5, fontWeight: "900", color: "#b91c1c" }}>
                          Total Returnable to Company: {fmtINR(totalReturnable)}
                        </Text>
                        <Text style={{ fontSize: 10, color: "#991b1b", marginTop: 1 }}>
                          Enhanced ({fmtINR(c.outstandingAmount)}) + Penalty ({fmtINR(unpaidPenalty)}) = {fmtINR(totalReturnable)}
                        </Text>
                      </View>
                    )}
                    {c.status === "RETURN_REQUEST_PENDING_ACCOUNTS" && (
                      <Text style={{ fontSize: 11, color: "#0e7490", marginTop: 3 }}>
                        Submitted to Accounts on {fmtDate(c.pendingAccountsSince)}. Daily penalty is paused during Accounts review.
                      </Text>
                    )}
                    {canReturnNow && (
                      <TouchableOpacity
                        onPress={() => openEnhancedReturnModal(c)}
                        style={{ marginTop: 10, backgroundColor: "#4f46e5", borderRadius: 10, paddingVertical: 9, alignItems: "center" }}
                      >
                        <Text style={{ color: "#ffffff", fontSize: 12, fontWeight: "800" }}>
                          {unpaidPenalty > 0
                            ? `Submit Complete Return (${fmtINR(totalReturnable)} — Enhanced + Penalty)`
                            : `Submit Complete Return (${fmtINR(totalReturnable)}) to Accounts`}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              });
            })()}

            {(enhancedData?.deferRequests || []).length > 0 && (
              <View style={{ backgroundColor: "#f5f3ff", borderRadius: 14, padding: 12, borderWidth: 1, borderColor: "#ddd6fe" }}>
                <Text style={{ fontSize: 13, fontWeight: "800", color: "#5b21b6", marginBottom: 6 }}>
                  Defer Request History ({enhancedData.deferRequests.length})
                </Text>
                {enhancedData.deferRequests.map((dr) => (
                  <View key={String(dr._id)} style={{ borderTopWidth: 1, borderTopColor: "#ede9fe", paddingVertical: 6 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ fontSize: 11.5, fontWeight: "800", color: "#4c1d95" }}>
                        Choice: DEFER • {fmtINR(dr.outstandingAtRequest)}
                        {dr.lodgingClaimNumber ? ` (Claim #${dr.lodgingClaimNumber})` : ""}
                      </Text>
                      <Text
                        style={{
                          fontSize: 10.5,
                          fontWeight: "800",
                          color: dr.status === "APPROVED" ? "#059669" : dr.status === "REJECTED" ? "#dc2626" : "#7c3aed",
                        }}
                      >
                        {dr.status}
                      </Text>
                    </View>
                    {dr.reason ? (
                      <Text style={{ fontSize: 10.5, color: "#5b21b6", marginTop: 2 }}>
                        Your Reason: {dr.reason}
                      </Text>
                    ) : null}
                    {dr.rmRemarks ? (
                      <Text style={{ fontSize: 10.5, color: "#3730a3", marginTop: 2 }}>
                        RM Remark: {dr.rmRemarks}
                      </Text>
                    ) : null}
                    <Text style={{ fontSize: 10, color: "#64748b", marginTop: 2 }}>
                      Requested: {fmtDate(dr.createdAt)}{dr.decidedAt ? ` • Decided: ${fmtDate(dr.decidedAt)}` : ""}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {(enhancedData?.penalties || []).length > 0 && (
              <View style={{ backgroundColor: "#fff1f2", borderRadius: 14, padding: 12, borderWidth: 1, borderColor: "#fecdd3" }}>
                <Text style={{ fontSize: 13, fontWeight: "800", color: "#9f1239", marginBottom: 6 }}>
                  Daily Penalty History ({enhancedData.penalties.length})
                </Text>
                {enhancedData.penalties.map((p) => (
                  <View key={String(p._id)} style={{ borderTopWidth: 1, borderTopColor: "#ffe4e6", paddingVertical: 6 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={{ fontSize: 11, fontWeight: "800", color: "#881337" }}>{p.penaltyDate}</Text>
                      <Text style={{ fontSize: 12, fontWeight: "900", color: "#dc2626" }}>+{fmtINR(p.penaltyAmount)}</Text>
                    </View>
                    <Text style={{ fontSize: 10, color: "#9f1239", marginTop: 2 }}>
                      {p.ratePercent}% of {fmtINR(p.outstandingAmount)} • {p.reason}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {(enhancedData?.returnHistory || []).length > 0 && (
              <View style={{ backgroundColor: "#ffffff", borderRadius: 14, padding: 12, borderWidth: 1, borderColor: "#e2e8f0" }}>
                <Text style={{ fontSize: 13, fontWeight: "800", color: "#0f172a", marginBottom: 6 }}>
                  Enhanced Return History ({enhancedData.returnHistory.length})
                </Text>
                {enhancedData.returnHistory.map((rh) => (
                  <View key={String(rh._id)} style={{ borderTopWidth: 1, borderTopColor: "#f1f5f9", paddingVertical: 6 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={{ fontSize: 12, fontWeight: "800", color: "#0f172a" }}>{fmtINR(rh.requestedAmount)}</Text>
                      <Text style={{ fontSize: 11, fontWeight: "800", color: rh.status === "APPROVED" ? "#059669" : rh.status === "REJECTED" ? "#dc2626" : "#0e7490" }}>
                        {rh.status}
                      </Text>
                    </View>
                    {Number(rh.penaltyAmount || 0) > 0 && (
                      <Text style={{ fontSize: 10.5, fontWeight: "700", color: "#b91c1c", marginTop: 1 }}>
                        Includes Enhanced {fmtINR(rh.enhancedPrincipal)} + Penalty {fmtINR(rh.penaltyAmount)}
                      </Text>
                    )}
                    <Text style={{ fontSize: 10, color: "#64748b" }}>
                      Submitted: {fmtDate(rh.submittedAt)}{rh.processedAt ? ` • Confirmed: ${fmtDate(rh.processedAt)}` : ""}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {tab === "ledger" && (
          <>
            {loading ? (
              <ActivityIndicator size="large" color="#4f46e5" style={{ marginTop: 24 }} />
            ) : transactions.length === 0 ? (
              <View style={styles.emptyBox}>
                <Receipt size={32} color="#cbd5e1" />
                <Text style={styles.emptyTitle}>No wallet transactions yet</Text>
                <Text style={styles.emptySub}>
                  Allocations, enhancements, returns, claim deductions and settlements will appear here.
                </Text>
              </View>
            ) : (
              transactions.map((t) => {
                const isAdd = t.direction === "CR";
                const cls = classifyTransaction(t);

                return (
                  <View
                    key={t._id}
                    style={[
                      styles.txnCard,
                      {
                        borderColor: cls.borderColor,
                        backgroundColor: cls.cardBg,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.txnIcon,
                        {
                          backgroundColor:
                            cls.kind === "ENHANCEMENT"
                              ? "#dcfce7"
                              : cls.kind === "RETURN"
                                ? "#fee2e2"
                                : isAdd
                                  ? "#ecfdf5"
                                  : "#fef2f2",
                        },
                      ]}
                    >
                      {isAdd ? (
                        <ArrowDownLeft size={18} color="#059669" />
                      ) : (
                        <ArrowUpRight size={18} color="#dc2626" />
                      )}
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={styles.txnBadgeRow}>
                        <View style={[styles.catBadge, { backgroundColor: cls.badgeBg }]}>
                          <Text style={[styles.catBadgeText, { color: cls.badgeColor }]}>
                            {cls.badgeText}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.txnTopRow}>
                        <Text style={[styles.txnType, { flex: 1, marginRight: 8 }]} numberOfLines={2}>
                          {t.description || "Petty Cash Entry"}
                        </Text>
                        <Text
                          style={[
                            styles.txnAmount,
                            { color: isAdd ? "#059669" : "#dc2626" },
                          ]}
                        >
                          {isAdd ? "+" : "-"}
                          {fmtINR(t.amount)}
                        </Text>
                      </View>

                      <View style={styles.txnAuditGrid}>
                        <Text style={styles.txnBalAfter}>
                          Balance: {fmtINR(t.balanceBefore)} → {fmtINR(t.balanceAfter)}
                        </Text>
                      </View>

                      <View style={styles.txnMetaRow}>
                        <Text style={styles.txnDate}>{fmtDate(t.createdAt)}</Text>
                        {t.reference ? (
                          <Text style={styles.txnRef}>Ref: {t.reference}</Text>
                        ) : null}
                      </View>
                    </View>
                  </View>
                );
              })
            )}

            {pagination.pages > 1 && (
              <View style={styles.pageRow}>
                <TouchableOpacity
                  disabled={pagination.page <= 1}
                  onPress={() => load(pagination.page - 1, false)}
                  style={[styles.pageBtn, pagination.page <= 1 && { opacity: 0.4 }]}
                >
                  <ChevronLeft size={16} color="#334155" />
                </TouchableOpacity>
                <Text style={styles.pageText}>
                  Page {pagination.page} of {pagination.pages}
                </Text>
                <TouchableOpacity
                  disabled={pagination.page >= pagination.pages}
                  onPress={() => load(pagination.page + 1, false)}
                  style={[styles.pageBtn, pagination.page >= pagination.pages && { opacity: 0.4 }]}
                >
                  <ChevronRight size={16} color="#334155" />
                </TouchableOpacity>
              </View>
            )}
          </>
        )}

        {tab === "enhance_requests" && (
          <>
            {requests.length === 0 ? (
              <View style={styles.emptyBox}>
                <Wallet size={32} color="#cbd5e1" />
                <Text style={styles.emptyTitle}>No enhancement requests</Text>
                <Text style={styles.emptySub}>
                  Tap "Request Enhancement" above when you need an allocation increase for a tour.
                </Text>
              </View>
            ) : (
              requests.map((r) => {
                const isTL = r.providerType === "TEAM_LEAD";
                const tlName = r.providerEmployee?.name || r.providerEmployeeName || "Team Lead";
                const isAwaitingAccept = r.status === "AWAITING_EMPLOYEE_ACCEPTANCE";
                const statusLabel = isAwaitingAccept
                  ? "READY TO ACCEPT"
                  : r.status === "PENDING_RM_APPROVAL"
                    ? (r.sameRmAndVp ? "AWAITING RM & DEPT. VP" : "AWAITING REPORTING MANAGER")
                    : r.status === "PENDING_VP_APPROVAL"
                      ? "AWAITING DEPT. VP"
                      : r.status === "PENDING" && isTL
                        ? "PENDING (TL)"
                        : r.status === "PENDING"
                          ? "AWAITING ACCOUNTS"
                          : r.status;
                const badgeBg =
                  r.status === "FULFILLED"
                    ? "#ecfdf5"
                    : r.status === "REJECTED"
                      ? "#fef2f2"
                      : isAwaitingAccept
                        ? "#eef2ff"
                        : "#fffbeb";
                const badgeColor =
                  r.status === "FULFILLED"
                    ? "#059669"
                    : r.status === "REJECTED"
                      ? "#dc2626"
                      : isAwaitingAccept
                        ? "#4f46e5"
                        : "#d97706";
                const isBusy = acceptingId === r._id;

                return (
                  <View
                    key={r._id}
                    style={[
                      styles.reqCard,
                      isAwaitingAccept && { borderColor: "#6366f1", backgroundColor: "#fafaff" },
                    ]}
                  >
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => setRequestDetailModal({ kind: "ENHANCE", item: r })}
                    >
                      <View style={styles.txnTopRow}>
                        <Text style={styles.reqAmount}>
                          Requested: +{fmtINR(r.requestedAmount)}
                        </Text>
                        <View style={[styles.reqStatusBadge, { backgroundColor: badgeBg }]}>
                          <Text style={[styles.reqStatusText, { color: badgeColor }]}>
                            {statusLabel}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.providerChipRow}>
                        <View
                          style={[
                            styles.providerChip,
                            { backgroundColor: isTL ? "#f3e8ff" : "#eef2ff" },
                          ]}
                        >
                          <Text
                            style={[
                              styles.providerChipText,
                              { color: isTL ? "#7e22ce" : "#4338ca" },
                            ]}
                          >
                            {isTL ? `Team Lead: ${tlName}` : "Company (Accounts)"}
                          </Text>
                        </View>
                      </View>

                      {r.approvedAmount > 0 && (
                        <Text style={styles.reqApproved}>
                          {isAwaitingAccept
                            ? `Sent by ${tlName}: +${fmtINR(r.approvedAmount)} (Tap Accept to credit)`
                            : `Approved & Added to Petty Cash Balance: +${fmtINR(r.approvedAmount)}`}
                        </Text>
                      )}

                      <Text style={styles.txnDesc}>{r.reason}</Text>

                      {isTL && r.tlRemarks ? (
                        <Text style={styles.reqRemarks}>Team Lead Remark: {r.tlRemarks}</Text>
                      ) : !isTL && r.remarks ? (
                        <Text style={styles.reqRemarks}>Accounts Remark: {r.remarks}</Text>
                      ) : null}
                    </TouchableOpacity>

                    {Array.isArray(r.tlProofs) && r.tlProofs.length > 0 && (
                      <View style={styles.proofThumbRow}>
                        {r.tlProofs.map((att, idx) => {
                          const url = resolveProofImageUrl(typeof att === "string" ? att : att?.url);
                          if (!url) return null;
                          return (
                            <TouchableOpacity
                              key={`${r._id}_tlp_${idx}`}
                              onPress={() => setPhotoPreviewModal({ visible: true, uri: url, title: `Advance Proof #${idx + 1}` })}
                              style={styles.proofThumbItem}
                            >
                              <Image source={{ uri: url }} style={styles.proofThumbImg} />
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}

                    {isAwaitingAccept && (
                      <TouchableOpacity
                        style={[styles.acceptAdvanceBtn, isBusy && { opacity: 0.6 }]}
                        disabled={isBusy}
                        onPress={() => handleAcceptAdvance(r)}
                        activeOpacity={0.85}
                      >
                        {isBusy ? (
                          <ActivityIndicator size="small" color="#ffffff" />
                        ) : (
                          <>
                            <CheckCircle2 size={16} color="#ffffff" />
                            <Text style={styles.acceptAdvanceBtnText}>
                              Accept Advance (+{fmtINR(r.approvedAmount)})
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    )}

                    {!isTL && !(Array.isArray(r.vpApproval?.approvers) && r.vpApproval.approvers.some((s) => String(s?.status || "").toUpperCase() === "APPROVED")) && (
                      r.status === "PENDING_RM_APPROVAL"
                      || (r.status === "PENDING_VP_APPROVAL" && (!r.rmApproval || r.rmApproval.status === "NOT_REQUIRED"))
                      || (r.status === "PENDING" && (!r.rmApproval || r.rmApproval.status === "NOT_REQUIRED") && (!r.vpApproval || r.vpApproval.status === "NOT_REQUIRED"))
                    ) && (
                      <View style={styles.pendingActionRow}>
                        <TouchableOpacity
                          style={styles.editReqBtn}
                          onPress={() => openEditEnhanceModal(r)}
                          disabled={deletingRequestId === r._id}
                          activeOpacity={0.8}
                        >
                          <Pencil size={13} color="#4338ca" />
                          <Text style={styles.editReqBtnText}>Edit</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.deleteReqBtn, deletingRequestId === r._id && { opacity: 0.6 }]}
                          onPress={() => handleDeleteRequest(r)}
                          disabled={deletingRequestId === r._id}
                          activeOpacity={0.8}
                        >
                          {deletingRequestId === r._id ? (
                            <ActivityIndicator size="small" color="#dc2626" />
                          ) : (
                            <>
                              <Trash2 size={13} color="#dc2626" />
                              <Text style={styles.deleteReqBtnText}>Delete</Text>
                            </>
                          )}
                        </TouchableOpacity>
                      </View>
                    )}

                    <View style={styles.txnMetaRow}>
                      <Text style={styles.txnDate}>{fmtDate(r.createdAt)}</Text>
                      <TouchableOpacity
                        style={styles.viewDetailsPill}
                        onPress={() => setRequestDetailModal({ kind: "ENHANCE", item: r })}
                        activeOpacity={0.75}
                      >
                        <Text style={styles.viewDetailsPillText}>View Details</Text>
                        <ChevronRight size={13} color="#4f46e5" />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })
            )}
          </>
        )}

        {tab === "return_requests" && (
          <>
            {returnRequests.length === 0 ? (
              <View style={styles.emptyBox}>
                <CornerUpLeft size={32} color="#cbd5e1" />
                <Text style={styles.emptyTitle}>No return requests</Text>
                <Text style={styles.emptySub}>
                  Tap "Return Request" above when you want to return excess petty cash to Accounts.
                </Text>
              </View>
            ) : (
              returnRequests.map((r) => {
                const displayStatus = r.status === "PROCESSED" ? "APPROVED" : r.status;
                const isApproved = displayStatus === "APPROVED";
                const isRejected = displayStatus === "REJECTED";
                const isTL = r.recipientType === "TEAM_LEAD";
                const tlName = r.recipientEmployee?.name || r.recipientEmployeeName || "Team Lead";
                return (
                  <View key={r._id} style={styles.reqCard}>
                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => setRequestDetailModal({ kind: "RETURN", item: r })}
                    >
                      <View style={styles.txnTopRow}>
                        <Text style={styles.reqAmount}>
                          Requested Return: -{fmtINR(r.requestedAmount)}
                        </Text>
                        <View
                          style={[
                            styles.reqStatusBadge,
                            isApproved
                              ? { backgroundColor: "#ecfdf5" }
                              : isRejected
                                ? { backgroundColor: "#fef2f2" }
                                : { backgroundColor: "#fffbeb" },
                          ]}
                        >
                          <Text
                            style={[
                              styles.reqStatusText,
                              isApproved
                                ? { color: "#059669" }
                                : isRejected
                                  ? { color: "#dc2626" }
                                  : { color: "#d97706" },
                            ]}
                          >
                            {displayStatus === "PENDING" && isTL ? "PENDING (TL)" : displayStatus}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.providerChipRow}>
                        <View
                          style={[
                            styles.providerChip,
                            { backgroundColor: isTL ? "#f3e8ff" : "#eef2ff" },
                          ]}
                        >
                          <Text
                            style={[
                              styles.providerChipText,
                              { color: isTL ? "#7e22ce" : "#4338ca" },
                            ]}
                          >
                            {isTL ? `Return To Team Lead: ${tlName}` : "Return To: Company (Accounts)"}
                          </Text>
                        </View>
                      </View>
                      {r.approvedAmount > 0 && (
                        <Text style={[styles.reqApproved, { color: "#b91c1c" }]}>
                          Approved Return Amount: -{fmtINR(r.approvedAmount)}
                        </Text>
                      )}
                      {(r.remarks || r.employeeRemarks || r.reason) ? (
                        <Text style={styles.txnDesc}>
                          Remark: {r.remarks || r.employeeRemarks || r.reason}
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                    {Array.isArray(r.attachments) && r.attachments.length > 0 && (
                      <View style={styles.proofThumbRow}>
                        {r.attachments.map((att, idx) => {
                          const url = resolveProofImageUrl(typeof att === "string" ? att : att?.url);
                          if (!url) return null;
                          return (
                            <TouchableOpacity
                              key={`${r._id}_att_${idx}`}
                              onPress={() => setPhotoPreviewModal({ visible: true, uri: url, title: `Return Proof #${idx + 1}` })}
                              style={styles.proofThumbItem}
                            >
                              <Image source={{ uri: url }} style={styles.proofThumbImg} />
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                    {r.accountsRemarks ? (
                      <Text style={styles.reqRemarks}>
                        {isTL ? "Team Lead Remark: " : "Accounts Remark: "}{r.accountsRemarks}
                      </Text>
                    ) : null}
                    {displayStatus === "PENDING" && (
                      <View style={styles.pendingActionRow}>
                        <TouchableOpacity
                          style={styles.editReqBtn}
                          onPress={() => openEditReturnModal(r)}
                          disabled={deletingReturnId === r._id}
                          activeOpacity={0.8}
                        >
                          <Pencil size={13} color="#4338ca" />
                          <Text style={styles.editReqBtnText}>Edit</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.deleteReqBtn, deletingReturnId === r._id && { opacity: 0.6 }]}
                          onPress={() => handleDeleteReturnRequest(r)}
                          disabled={deletingReturnId === r._id}
                          activeOpacity={0.8}
                        >
                          {deletingReturnId === r._id ? (
                            <ActivityIndicator size="small" color="#dc2626" />
                          ) : (
                            <>
                              <Trash2 size={13} color="#dc2626" />
                              <Text style={styles.deleteReqBtnText}>Delete</Text>
                            </>
                          )}
                        </TouchableOpacity>
                      </View>
                    )}
                    {isRejected && !isTL && (() => {
                      const linkedCredit = r.enhancedCreditId
                        ? (enhancedData?.credits || []).find((c) => String(c._id) === String(r.enhancedCreditId))
                        : null;
                      const canResubmitEnh = Boolean(
                        linkedCredit
                        && getCreditTotalReturnable(linkedCredit) > 0
                        && linkedCredit.status !== "RETURNED"
                        && linkedCredit.status !== "REVERSED"
                        && linkedCredit.status !== "RETURN_REQUEST_PENDING_ACCOUNTS"
                      );
                      const canResubmitNormal = !r.enhancedCreditId;
                      if (!canResubmitEnh && !canResubmitNormal) return null;
                      return (
                        <View style={styles.pendingActionRow}>
                          <TouchableOpacity
                            style={styles.editReqBtn}
                            activeOpacity={0.85}
                            onPress={() => {
                              if (canResubmitEnh) {
                                openEnhancedReturnModal(linkedCredit);
                                return;
                              }
                              const dueDeferRej = (enhancedData?.credits || []).find(
                                (c) => c.status === "RETURN_DUE" && c.deadlineTrigger === "DEFER_REJECTED" && getCreditTotalReturnable(c) > 0
                              );
                              if (dueDeferRej) {
                                openEnhancedReturnModal(dueDeferRej);
                                return;
                              }
                              setEditingReturnRequest(null);
                              setRetEnhancedCredit(null);
                              setRetRecipientType("COMPANY");
                              setRetRecipientId("");
                              const prefillAmt = Number(r.requestedAmount || 0);
                              setRetAmount(prefillAmt > 0 ? String(prefillAmt) : "");
                              setRetRemarks(String(r.remarks || r.employeeRemarks || r.reason || ""));
                              setRetProofs([]);
                              setRetConfirmVisible(false);
                              setRetModal(true);
                            }}
                          >
                            <CornerUpLeft size={13} color="#4338ca" />
                            <Text style={styles.editReqBtnText}>Resubmit Return Request</Text>
                          </TouchableOpacity>
                        </View>
                      );
                    })()}
                    <View style={styles.txnMetaRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.txnDate}>Submitted: {fmtDate(r.createdAt)}</Text>
                        {(r.reviewedAt || r.processedAt) ? (
                          <Text style={styles.txnDate}>
                            {isRejected ? "Reviewed: " : "Approved: "}
                            {fmtDate(r.reviewedAt || r.processedAt)}
                          </Text>
                        ) : null}
                      </View>
                      <TouchableOpacity
                        style={styles.viewDetailsPill}
                        onPress={() => setRequestDetailModal({ kind: "RETURN", item: r })}
                        activeOpacity={0.75}
                      >
                        <Text style={styles.viewDetailsPillText}>View Details</Text>
                        <ChevronRight size={13} color="#4f46e5" />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })
            )}
          </>
        )}
      </ScrollView>

      {/* Modal: Request Enhancement */}
      <Modal
        visible={reqModal}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setReqModal(false);
          setEditingRequest(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingRequest ? "Edit Petty Cash Enhancement" : "Request Petty Cash Enhancement"}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setReqModal(false);
                  setEditingRequest(null);
                }}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            <Text style={styles.modalSub}>
              Approved enhancements increase your Petty Cash Balance ({fmtINR(currentBalance)}). Your Base Limit ({fmtINR(currentBaseLimit)}) remains unchanged.
            </Text>

            <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false}>
              <Text style={styles.inputLabel}>Request Petty Cash Advance From *</Text>
              <View style={styles.providerToggleRow}>
                {[
                  { key: "COMPANY", label: "Company (Accounts)" },
                  { key: "TEAM_LEAD", label: "Team Lead" },
                ].map((opt) => {
                  const active = reqProviderType === opt.key;
                  return (
                    <TouchableOpacity
                      key={opt.key}
                      style={[styles.providerToggleBtn, active && styles.providerToggleBtnActive]}
                      onPress={() => {
                        setReqProviderType(opt.key);
                        if (opt.key === "TEAM_LEAD" && !reqProviderId && advanceProviders.length === 1) {
                          setReqProviderId(String(advanceProviders[0]._id));
                        }
                      }}
                      activeOpacity={0.85}
                    >
                      <Text style={[styles.providerToggleText, active && styles.providerToggleTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {reqProviderType === "TEAM_LEAD" && (
                <View style={styles.tlPickerBox}>
                  <Text style={styles.inputLabel}>Select Team Lead (Only One) *</Text>
                  {advanceProviders.length === 0 ? (
                    <Text style={styles.tlEmptyText}>
                      No other Team Lead is configured as an advance provider. Please select Company (Accounts).
                    </Text>
                  ) : (
                    advanceProviders.map((tl) => {
                      const selected = String(reqProviderId) === String(tl._id);
                      return (
                        <TouchableOpacity
                          key={String(tl._id)}
                          style={[styles.tlOptionRow, selected && styles.tlOptionRowSelected]}
                          onPress={() => setReqProviderId(String(tl._id))}
                          activeOpacity={0.8}
                        >
                          <View style={[styles.tlRadioOuter, selected && styles.tlRadioOuterSelected]}>
                            {selected && <View style={styles.tlRadioInner} />}
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.tlOptionName, selected && { color: "#4338ca" }]}>
                              {tl.name}
                            </Text>
                            <Text style={styles.tlOptionMeta}>
                              {[tl.employeeIdCode, tl.designation, tl.department].filter(Boolean).join(" • ") || "Team Lead"}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>
              )}

              <Text style={styles.inputLabel}>Enhancement Amount Required (₹) *</Text>
              <TextInput
                value={reqAmount}
                onChangeText={(t) => setReqAmount(t.replace(/[^0-9]/g, ""))}
                keyboardType="number-pad"
                placeholder="e.g. 2000"
                style={styles.input}
              />

              <Text style={styles.inputLabel}>Reason (e.g. upcoming outstation tour) *</Text>
              <TextInput
                value={reqReason}
                onChangeText={setReqReason}
                placeholder="Describe the tour or travel expense requirement"
                multiline
                numberOfLines={3}
                style={[styles.input, { height: 80, textAlignVertical: "top" }]}
              />

              <View style={styles.modalBtnRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => {
                    setReqModal(false);
                    setEditingRequest(null);
                  }}
                >
                  <Text style={styles.cancelBtnText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={submitting || (reqProviderType === "TEAM_LEAD" && advanceProviders.length === 0)}
                  style={[
                    styles.submitBtn,
                    (submitting || (reqProviderType === "TEAM_LEAD" && advanceProviders.length === 0)) && { opacity: 0.5 },
                  ]}
                  onPress={handleCreateRequest}
                >
                  <Text style={styles.submitBtnText}>
                    {submitting
                      ? (editingRequest ? "Saving…" : "Submitting…")
                      : (editingRequest ? "Save Changes" : "Submit Request")}
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Modal: Return Request */}
      <Modal
        visible={retModal && !photoPreviewModal.visible}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setRetConfirmVisible(false);
          setRetModal(false);
          setEditingReturnRequest(null);
          setRetEnhancedCredit(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {retEnhancedCredit && retRecipientType === "COMPANY"
                  ? "Return Enhanced Petty Cash"
                  : editingReturnRequest
                    ? "Edit Petty Cash Return Request"
                    : "Petty Cash Return Request"}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setRetConfirmVisible(false);
                  setRetModal(false);
                  setEditingReturnRequest(null);
                  setRetEnhancedCredit(null);
                }}
              >
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>
            {(() => {
              const isCompanyEnhanced = Boolean(retEnhancedCredit) && retRecipientType === "COMPANY";
              const enhPrincipal = isCompanyEnhanced ? Number(retEnhancedCredit.outstandingAmount || 0) : 0;
              const enhPenalty = isCompanyEnhanced ? getCreditUnpaidPenalty(retEnhancedCredit) : 0;
              const enhTotal = isCompanyEnhanced ? getCreditTotalReturnable(retEnhancedCredit) : 0;
              const activeOtherEnhanced = !retEnhancedCredit && retRecipientType === "COMPANY"
                ? (enhancedData?.credits || []).find(
                    (c) =>
                      getCreditTotalReturnable(c) > 0 &&
                      c.status !== "RETURNED" &&
                      c.status !== "REVERSED" &&
                      c.status !== "RETURN_REQUEST_PENDING_ACCOUNTS"
                  )
                : null;
              return (
                <>
            <Text style={styles.modalSub}>
              {isCompanyEnhanced
                ? enhPenalty > 0
                  ? `Return your Enhanced Petty Cash (${fmtINR(enhPrincipal)}) + Penalty (${fmtINR(enhPenalty)}) = ${fmtINR(enhTotal)} to the company. Allowed even if your balance goes below Base Limit or negative.`
                  : `Return your outstanding Enhanced Petty Cash (${fmtINR(enhTotal)}) to the company. Allowed even if your balance goes below Base Limit or negative.`
                : `You can return any petty cash amount to Company (Accounts) or a Team Lead, even if your balance goes below Base Limit or becomes negative.`}
            </Text>

            {/* Read-only Current Base Limit, Current Petty Cash Balance & Return Amount */}
            <View style={styles.summaryReadOnlyRow}>
              <View style={styles.summaryReadOnlyBox}>
                <Text style={styles.summaryReadOnlyLabel}>Base Limit</Text>
                <Text style={styles.summaryReadOnlyValue}>{fmtINR(currentBaseLimit)}</Text>
              </View>
              <View style={styles.summaryReadOnlyBox}>
                <Text style={styles.summaryReadOnlyLabel}>Petty Cash Balance</Text>
                <Text style={[styles.summaryReadOnlyValue, { color: currentBalance < 0 ? "#dc2626" : "#059669" }]}>
                  {fmtINR(currentBalance)}
                </Text>
              </View>
              <View style={styles.summaryReadOnlyBox}>
                <Text style={styles.summaryReadOnlyLabel}>
                  {isCompanyEnhanced ? (enhPenalty > 0 ? "Total (Incl. Penalty)" : "Enhanced Return") : "After Return"}
                </Text>
                <Text style={[styles.summaryReadOnlyValue, { color: "#dc2626" }]}>
                  {isCompanyEnhanced
                    ? fmtINR(enhTotal)
                    : fmtINR(currentBalance - (Number.isFinite(Number(retAmount)) && Number(retAmount) > 0 ? Number(retAmount) : 0))}
                </Text>
              </View>
            </View>
            {wallet?.reservedReturn > 0 && (
              <Text style={styles.reservedHint}>
                Pending return requests total: {fmtINR(wallet.reservedReturn)}
              </Text>
            )}

            {!retConfirmVisible ? (
              <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator={false}>
                {!(editingReturnRequest && retEnhancedCredit) && (
                  <>
                    <Text style={styles.inputLabel}>Return Petty Cash To *</Text>
                    <View style={styles.providerToggleRow}>
                      {[
                        { key: "COMPANY", label: "Company (Accounts)" },
                        { key: "TEAM_LEAD", label: "Team Lead" },
                      ].map((opt) => {
                        const active = retRecipientType === opt.key;
                        return (
                          <TouchableOpacity
                            key={opt.key}
                            style={[styles.providerToggleBtn, active && styles.providerToggleBtnActive]}
                            onPress={() => {
                              setRetRecipientType(opt.key);
                              if (opt.key === "TEAM_LEAD") {
                                if (!retRecipientId && advanceProviders.length === 1) {
                                  setRetRecipientId(String(advanceProviders[0]._id));
                                }
                                if (retEnhancedCredit) {
                                  setRetAmount("");
                                  if (/^Returning complete Enhanced Petty Cash/i.test(String(retRemarks || "").trim())) {
                                    setRetRemarks("");
                                  }
                                }
                              } else if (opt.key === "COMPANY" && retEnhancedCredit) {
                                const principalAmt = Number(retEnhancedCredit.outstandingAmount || 0);
                                const penaltyAmt = getCreditUnpaidPenalty(retEnhancedCredit);
                                const exactAmt = getCreditTotalReturnable(retEnhancedCredit);
                                setRetAmount(String(exactAmt || ""));
                                if (!String(retRemarks || "").trim()) {
                                  setRetRemarks(
                                    penaltyAmt > 0
                                      ? `Returning complete Enhanced Petty Cash (${fmtINR(principalAmt)}) + Penalty (${fmtINR(penaltyAmt)}) = ${fmtINR(exactAmt)}`
                                      : `Returning complete Enhanced Petty Cash of ${fmtINR(exactAmt)}`
                                  );
                                }
                              }
                            }}
                            activeOpacity={0.85}
                          >
                            <Text style={[styles.providerToggleText, active && styles.providerToggleTextActive]}>
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </>
                )}

                {isCompanyEnhanced ? (
                  <View style={{ backgroundColor: enhPenalty > 0 ? "#fef2f2" : "#eef2ff", borderColor: enhPenalty > 0 ? "#fecaca" : "#c7d2fe", borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 10 }}>
                    <Text style={{ fontSize: 11.5, fontWeight: "800", color: enhPenalty > 0 ? "#991b1b" : "#3730a3" }}>
                      Enhanced Petty Cash Return (Company / Accounts)
                    </Text>
                    {enhPenalty > 0 ? (
                      <Text style={{ fontSize: 11, color: "#b91c1c", fontWeight: "700", marginTop: 3 }}>
                        Enhanced Amount: {fmtINR(enhPrincipal)} + Total Penalty: {fmtINR(enhPenalty)} = Total Return: {fmtINR(enhTotal)}
                      </Text>
                    ) : null}
                    <Text style={{ fontSize: 11, color: enhPenalty > 0 ? "#991b1b" : "#4338ca", marginTop: 2 }}>
                      Complete return ({fmtINR(enhTotal)}) will be submitted to Accounts (allowed even if your petty cash balance goes below Base Limit or negative).
                    </Text>
                  </View>
                ) : activeOtherEnhanced ? (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => openEnhancedReturnModal(activeOtherEnhanced)}
                    style={{
                      backgroundColor: "#eef2ff",
                      borderColor: "#c7d2fe",
                      borderWidth: 1,
                      borderRadius: 10,
                      padding: 9,
                      marginBottom: 10,
                    }}
                  >
                    <Text style={{ fontSize: 11.5, fontWeight: "800", color: "#3730a3" }}>
                      Returning Enhanced Petty Cash ({fmtINR(getCreditTotalReturnable(activeOtherEnhanced))})?
                    </Text>
                    <Text style={{ fontSize: 10.5, color: "#4338ca", marginTop: 2 }}>
                      Tap here to link this return directly to your active Enhanced Petty Cash credit (including any penalty).
                    </Text>
                  </TouchableOpacity>
                ) : null}

                {retRecipientType === "TEAM_LEAD" && (
                  <View style={styles.tlPickerBox}>
                    <Text style={styles.inputLabel}>Select Team Lead (Only One) *</Text>
                    {advanceProviders.length === 0 ? (
                      <Text style={styles.tlEmptyText}>
                        No other Team Lead is configured as an advance provider. Please select Company (Accounts).
                      </Text>
                    ) : (
                      advanceProviders.map((tl) => {
                        const selected = String(retRecipientId) === String(tl._id);
                        return (
                          <TouchableOpacity
                            key={String(tl._id)}
                            style={[styles.tlOptionRow, selected && styles.tlOptionRowSelected]}
                            onPress={() => setRetRecipientId(String(tl._id))}
                            activeOpacity={0.8}
                          >
                            <View style={[styles.tlRadioOuter, selected && styles.tlRadioOuterSelected]}>
                              {selected && <View style={styles.tlRadioInner} />}
                            </View>
                            <View style={{ flex: 1 }}>
                              <Text style={[styles.tlOptionName, selected && { color: "#4338ca" }]}>
                                {tl.name}
                              </Text>
                              <Text style={styles.tlOptionMeta}>
                                {[tl.employeeIdCode, tl.designation, tl.department].filter(Boolean).join(" • ") || "Team Lead"}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        );
                      })
                    )}
                  </View>
                )}

                <Text style={styles.inputLabel}>
                  {isCompanyEnhanced
                    ? (enhPenalty > 0 ? `Auto-Fetched Return Amount (Enhanced + Penalty) *` : `Auto-Fetched Enhanced Return Amount *`)
                    : `Return Amount (₹) *`}
                </Text>
                {isCompanyEnhanced ? (
                  <View
                    style={{
                      backgroundColor: "#f8fafc",
                      borderWidth: 1.5,
                      borderColor: enhPenalty > 0 ? "#fca5a5" : "#c7d2fe",
                      borderRadius: 12,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      marginBottom: 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ fontSize: 16, fontWeight: "900", color: enhPenalty > 0 ? "#b91c1c" : "#1e1b4b" }}>
                        {fmtINR(enhTotal)}
                      </Text>
                      <View style={{ backgroundColor: "#e2e8f0", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 }}>
                        <Text style={{ fontSize: 10, fontWeight: "800", color: "#475569" }}>AUTO-FETCHED · FIXED</Text>
                      </View>
                    </View>
                    {enhPenalty > 0 ? (
                      <Text style={{ fontSize: 11, color: "#991b1b", fontWeight: "700", marginTop: 3 }}>
                        Enhanced {fmtINR(enhPrincipal)} + Penalty {fmtINR(enhPenalty)} = {fmtINR(enhTotal)} (cannot be edited)
                      </Text>
                    ) : (
                      <Text style={{ fontSize: 10.5, color: "#475569", marginTop: 2 }}>
                        Auto-fetched full enhanced amount (cannot be edited)
                      </Text>
                    )}
                  </View>
                ) : (
                  <TextInput
                    value={retAmount}
                    onChangeText={(t) => setRetAmount(t.replace(/[^0-9]/g, ""))}
                    keyboardType="number-pad"
                    placeholder="Enter amount to return"
                    style={styles.input}
                  />
                )}

                <Text style={styles.inputLabel}>Remark *</Text>
                <TextInput
                  value={retRemarks}
                  onChangeText={setRetRemarks}
                  placeholder="Enter remark for returning petty cash"
                  multiline
                  numberOfLines={2}
                  style={[styles.input, { height: 68, textAlignVertical: "top" }]}
                />

                <Text style={styles.inputLabel}>
                  Upload Payment Proof Photos * ({retProofs.length}/{MAX_RETURN_PROOF_IMAGES} max)
                </Text>
                <View style={styles.proofPickerRow}>
                  <TouchableOpacity
                    style={[
                      styles.proofPickerBtn,
                      (retUploadingProof || retProofs.length >= MAX_RETURN_PROOF_IMAGES) && { opacity: 0.45 },
                    ]}
                    onPress={() => handlePickReturnProof(true)}
                    disabled={retUploadingProof || retProofs.length >= MAX_RETURN_PROOF_IMAGES}
                  >
                    <Camera size={16} color="#4f46e5" />
                    <Text style={styles.proofPickerBtnText}>Camera</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.proofPickerBtn,
                      (retUploadingProof || retProofs.length >= MAX_RETURN_PROOF_IMAGES) && { opacity: 0.45 },
                    ]}
                    onPress={() => handlePickReturnProof(false)}
                    disabled={retUploadingProof || retProofs.length >= MAX_RETURN_PROOF_IMAGES}
                  >
                    <ImageIcon size={16} color="#4f46e5" />
                    <Text style={styles.proofPickerBtnText}>Gallery</Text>
                  </TouchableOpacity>
                </View>

                {retProofs.length > 0 && (
                  <View style={styles.proofThumbRow}>
                    {retProofs.map((p, pIdx) => {
                      const previewUri = resolveProofImageUrl(p.url) || p.uri;
                      return (
                        <View key={p.localId} style={styles.proofThumbWrap}>
                          <TouchableOpacity
                            style={styles.proofThumbTouch}
                            activeOpacity={0.8}
                            disabled={p.isUploading || !previewUri}
                            onPress={() => {
                              if (previewUri) {
                                setPhotoPreviewModal({
                                  visible: true,
                                  uri: previewUri,
                                  title: p.name || `Payment Proof #${pIdx + 1}`,
                                });
                              }
                            }}
                          >
                            <Image
                              source={{ uri: previewUri }}
                              style={styles.proofThumbImg}
                              resizeMode="cover"
                            />
                          </TouchableOpacity>
                          {p.isUploading && (
                            <View style={styles.proofUploadingOverlay}>
                              <ActivityIndicator size="small" color="#ffffff" />
                            </View>
                          )}
                          <TouchableOpacity
                            style={styles.proofRemoveBtn}
                            onPress={() => handleRemoveReturnProof(p.localId)}
                          >
                            <Trash2 size={11} color="#ffffff" />
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                  </View>
                )}

                <View style={styles.modalBtnRow}>
                  <TouchableOpacity
                    style={styles.cancelBtn}
                    onPress={() => {
                      setRetModal(false);
                      setEditingReturnRequest(null);
                      setRetEnhancedCredit(null);
                    }}
                  >
                    <Text style={styles.cancelBtnText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={retRecipientType === "TEAM_LEAD" && advanceProviders.length === 0}
                    style={[
                      styles.submitBtn,
                      { backgroundColor: "#dc2626" },
                      retRecipientType === "TEAM_LEAD" && advanceProviders.length === 0 && { opacity: 0.5 },
                    ]}
                    onPress={handleValidateReturnAndConfirm}
                  >
                    <Text style={styles.submitBtnText}>
                      {editingReturnRequest ? "Review & Save" : "Review & Submit"}
                    </Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            ) : (
              /* Confirmation Dialog Step before Submission */
              <View style={styles.confirmBox}>
                <View style={styles.confirmHeaderRow}>
                  <CheckCircle2 size={20} color="#dc2626" />
                  <Text style={styles.confirmTitle}>
                    {editingReturnRequest ? "Confirm Return Request Update" : "Confirm Petty Cash Return Request"}
                  </Text>
                </View>
                <Text style={styles.confirmDesc}>
                  {retRecipientType === "TEAM_LEAD"
                    ? `Please confirm that you want to submit this Return Request to Team Lead (${advanceProviders.find((p) => String(p._id) === String(retRecipientId))?.name || "Team Lead"}):`
                    : "Please confirm that you want to submit this Return Request to Accounts:"}
                </Text>
                <View style={styles.confirmDetailRow}>
                  <Text style={styles.confirmDetailLabel}>Return To:</Text>
                  <Text style={styles.confirmDetailValue}>
                    {retRecipientType === "TEAM_LEAD"
                      ? `Team Lead (${advanceProviders.find((p) => String(p._id) === String(retRecipientId))?.name || "Team Lead"})`
                      : "Company (Accounts)"}
                  </Text>
                </View>
                {isCompanyEnhanced && enhPenalty > 0 && (
                  <>
                    <View style={styles.confirmDetailRow}>
                      <Text style={styles.confirmDetailLabel}>Enhanced Amount:</Text>
                      <Text style={styles.confirmDetailValue}>{fmtINR(enhPrincipal)}</Text>
                    </View>
                    <View style={styles.confirmDetailRow}>
                      <Text style={styles.confirmDetailLabel}>Total Penalty:</Text>
                      <Text style={[styles.confirmDetailValue, { color: "#dc2626" }]}>{fmtINR(enhPenalty)}</Text>
                    </View>
                  </>
                )}
                <View style={styles.confirmDetailRow}>
                  <Text style={styles.confirmDetailLabel}>
                    {isCompanyEnhanced && enhPenalty > 0 ? "Total Return Amount:" : "Return Amount:"}
                  </Text>
                  <Text style={[styles.confirmDetailValue, { color: "#dc2626" }]}>
                    {fmtINR(Number(retAmount || 0))}
                  </Text>
                </View>
                <View style={styles.confirmDetailRow}>
                  <Text style={styles.confirmDetailLabel}>Balance After Approval:</Text>
                  <Text style={styles.confirmDetailValue}>
                    {fmtINR(currentBalance)} → {fmtINR(currentBalance - Number(retAmount || 0))}
                  </Text>
                </View>
                <View style={styles.confirmDetailRow}>
                  <Text style={styles.confirmDetailLabel}>Base Limit:</Text>
                  <Text style={styles.confirmDetailValue}>
                    {fmtINR(currentBaseLimit)} (Unchanged)
                  </Text>
                </View>
                <View style={styles.confirmDetailRow}>
                  <Text style={styles.confirmDetailLabel}>Remark:</Text>
                  <Text style={styles.confirmDetailValue}>{retRemarks.trim()}</Text>
                </View>
                {retProofs.filter((p) => p.url && !p.uploadFailed).length > 0 && (
                  <View style={styles.confirmDetailRow}>
                    <Text style={styles.confirmDetailLabel}>Proof Photos:</Text>
                    <Text style={styles.confirmDetailValue}>
                      {retProofs.filter((p) => p.url && !p.uploadFailed).length} attached
                    </Text>
                  </View>
                )}

                <View style={styles.modalBtnRow}>
                  <TouchableOpacity
                    disabled={retSubmitting}
                    style={styles.cancelBtn}
                    onPress={() => setRetConfirmVisible(false)}
                  >
                    <Text style={styles.cancelBtnText}>Back to Edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={retSubmitting}
                    style={[styles.submitBtn, { backgroundColor: "#dc2626" }]}
                    onPress={handleConfirmReturnSubmit}
                  >
                    <Text style={styles.submitBtnText}>
                      {retSubmitting
                        ? (editingReturnRequest ? "Saving…" : "Submitting…")
                        : (editingReturnRequest ? "Confirm & Save" : "Confirm & Submit")}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
                </>
              );
            })()}
          </View>
        </View>
      </Modal>

      {/* Modal: Request Details (Enhancement & Return) */}
      <Modal
        visible={!!requestDetailModal}
        transparent
        animationType="slide"
        onRequestClose={() => setRequestDetailModal(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.detailModalBox}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {requestDetailModal?.kind === "RETURN"
                  ? "Return Request Details"
                  : "Enhancement Request Details"}
              </Text>
              <TouchableOpacity onPress={() => setRequestDetailModal(null)}>
                <X size={20} color="#64748b" />
              </TouchableOpacity>
            </View>

            {requestDetailModal?.item && (() => {
              const isReturn = requestDetailModal.kind === "RETURN";
              const item = requestDetailModal.item;
              const isTL = isReturn
                ? item.recipientType === "TEAM_LEAD"
                : item.providerType === "TEAM_LEAD";
              const tlName = isReturn
                ? (item.recipientEmployee?.name || item.recipientEmployeeName || "Team Lead")
                : (item.providerEmployee?.name || item.providerEmployeeName || "Team Lead");
              const tlCode = isReturn
                ? item.recipientEmployee?.employeeIdCode
                : item.providerEmployee?.employeeIdCode;

              let statusLabel = item.status || "PENDING";
              let badgeBg = "#fffbeb";
              let badgeColor = "#d97706";
              if (isReturn) {
                const ds = item.status === "PROCESSED" ? "APPROVED" : item.status;
                statusLabel = ds === "PENDING" && isTL ? "PENDING (TL)" : ds;
                if (ds === "APPROVED") { badgeBg = "#ecfdf5"; badgeColor = "#059669"; }
                else if (ds === "REJECTED") { badgeBg = "#fef2f2"; badgeColor = "#dc2626"; }
              } else {
                const isAwaitingAccept = item.status === "AWAITING_EMPLOYEE_ACCEPTANCE";
                statusLabel = isAwaitingAccept
                  ? "READY TO ACCEPT"
                  : item.status === "PENDING_RM_APPROVAL"
                    ? (item.sameRmAndVp ? "AWAITING RM & DEPT. VP" : "AWAITING REPORTING MANAGER")
                    : item.status === "PENDING_VP_APPROVAL"
                      ? "AWAITING DEPT. VP"
                      : item.status === "PENDING" && isTL
                        ? "PENDING (TL)"
                        : item.status === "PENDING"
                          ? "AWAITING ACCOUNTS"
                          : item.status;
                if (item.status === "FULFILLED") { badgeBg = "#ecfdf5"; badgeColor = "#059669"; }
                else if (item.status === "REJECTED") { badgeBg = "#fef2f2"; badgeColor = "#dc2626"; }
                else if (isAwaitingAccept) { badgeBg = "#eef2ff"; badgeColor = "#4f46e5"; }
              }

              const proofs = isReturn
                ? (Array.isArray(item.attachments) ? item.attachments : [])
                : (Array.isArray(item.tlProofs) ? item.tlProofs : []);

              const reasonText = isReturn
                ? (item.remarks || item.employeeRemarks || item.reason || "")
                : (item.reason || "");

              const reviewerRemark = isReturn
                ? (item.accountsRemarks || item.reviewRemarks || "")
                : (isTL ? item.tlRemarks : item.remarks) || "";

              const rmStatus = item.rmApproval?.status;
              const vpStatus = item.vpApproval?.status;
              const showApprovalTrail = !isReturn && !isTL && (
                (rmStatus && rmStatus !== "NOT_REQUIRED")
                || (vpStatus && vpStatus !== "NOT_REQUIRED")
              );

              const stepBadgeColors = (st) => {
                if (st === "APPROVED") return { bg: "#ecfdf5", fg: "#059669" };
                if (st === "REJECTED") return { bg: "#fef2f2", fg: "#dc2626" };
                if (st === "PENDING") return { bg: "#fffbeb", fg: "#d97706" };
                return { bg: "#f1f5f9", fg: "#64748b" };
              };

              return (
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  style={styles.detailScroll}
                  contentContainerStyle={{ paddingBottom: 10 }}
                >
                  <View style={styles.detailStatusRow}>
                    <View style={[styles.providerChip, { backgroundColor: isTL ? "#f3e8ff" : "#eef2ff" }]}>
                      <Text style={[styles.providerChipText, { color: isTL ? "#7e22ce" : "#4338ca" }]}>
                        {isReturn
                          ? (isTL ? `Return To Team Lead` : "Return To Company (Accounts)")
                          : (isTL ? "Team Lead Advance" : "Company Enhancement")}
                      </Text>
                    </View>
                    <View style={[styles.reqStatusBadge, { backgroundColor: badgeBg }]}>
                      <Text style={[styles.reqStatusText, { color: badgeColor }]}>{statusLabel}</Text>
                    </View>
                  </View>

                  <View style={styles.detailAmountGrid}>
                    <View style={styles.detailAmountCard}>
                      <Text style={styles.detailAmountLabel}>
                        {isReturn ? "Requested Return" : "Requested Amount"}
                      </Text>
                      <Text style={[styles.detailAmountValue, { color: isReturn ? "#b91c1c" : "#1e1b4b" }]}>
                        {isReturn ? `-${fmtINR(item.requestedAmount)}` : `+${fmtINR(item.requestedAmount)}`}
                      </Text>
                    </View>
                    <View style={styles.detailAmountCard}>
                      <Text style={styles.detailAmountLabel}>
                        {isReturn ? "Approved Return" : (isTL ? "Sent Amount" : "Approved Amount")}
                      </Text>
                      <Text style={[styles.detailAmountValue, { color: item.approvedAmount > 0 ? (isReturn ? "#b91c1c" : "#059669") : "#94a3b8" }]}>
                        {item.approvedAmount > 0
                          ? `${isReturn ? "-" : "+"}${fmtINR(item.approvedAmount)}`
                          : "Pending"}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.detailSection}>
                    <Text style={styles.detailSectionTitle}>Request Summary</Text>
                    {isReturn && item.isEnhancedReturn && Number(item.penaltyAmount || 0) > 0 && (
                      <>
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>Enhanced Principal</Text>
                          <Text style={styles.detailVal}>{fmtINR(item.enhancedPrincipal)}</Text>
                        </View>
                        <View style={styles.detailRow}>
                          <Text style={styles.detailKey}>Penalty Included</Text>
                          <Text style={[styles.detailVal, { color: "#dc2626" }]}>{fmtINR(item.penaltyAmount)}</Text>
                        </View>
                      </>
                    )}
                    <View style={styles.detailRow}>
                      <Text style={styles.detailKey}>{isReturn ? "Return To" : "Provider"}</Text>
                      <Text style={styles.detailVal}>
                        {isTL ? `${tlName}${tlCode ? ` (${tlCode})` : ""}` : "Company (Accounts)"}
                      </Text>
                    </View>
                    <View style={styles.detailRow}>
                      <Text style={styles.detailKey}>Submitted On</Text>
                      <Text style={styles.detailVal}>{fmtDate(item.createdAt) || "—"}</Text>
                    </View>
                    {(item.reviewedAt || item.processedAt || item.fulfilledAt || item.tlDecidedAt) ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailKey}>Last Updated</Text>
                        <Text style={styles.detailVal}>
                          {fmtDate(item.fulfilledAt || item.processedAt || item.reviewedAt || item.tlDecidedAt)}
                        </Text>
                      </View>
                    ) : null}
                    {item.reviewedByName ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailKey}>Reviewed By</Text>
                        <Text style={styles.detailVal}>{item.reviewedByName}</Text>
                      </View>
                    ) : null}
                    {item.paymentReference ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailKey}>Payment Ref</Text>
                        <Text style={styles.detailVal}>{item.paymentReference}</Text>
                      </View>
                    ) : null}
                    {!isReturn && item.isEnhancedPettyCash ? (
                      <View style={styles.detailRow}>
                        <Text style={styles.detailKey}>Enhanced Tracking</Text>
                        <Text style={[styles.detailVal, { color: "#7c3aed" }]}>
                          Company Enhanced Petty Cash
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.detailSection}>
                    <Text style={styles.detailSectionTitle}>
                      {isReturn ? "Your Remark" : "Reason for Request"}
                    </Text>
                    <Text style={styles.detailParagraph}>{reasonText || "—"}</Text>
                  </View>

                  {showApprovalTrail && (
                    <View style={styles.detailSection}>
                      <Text style={styles.detailSectionTitle}>Approval Flow</Text>
                      {rmStatus && rmStatus !== "NOT_REQUIRED" && (
                        <View style={styles.detailStepCard}>
                          <View style={styles.detailStepHeader}>
                            <Text style={styles.detailStepLabel}>
                              {item.sameRmAndVp ? "RM & Dept. VP (Combined)" : "1. Reporting Manager"}
                            </Text>
                            <View style={[styles.reqStatusBadge, { backgroundColor: stepBadgeColors(rmStatus).bg }]}>
                              <Text style={[styles.reqStatusText, { color: stepBadgeColors(rmStatus).fg }]}>
                                {rmStatus}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.detailStepSub}>
                            {item.rmApproval?.decidedByName || item.rmApproval?.approverName || "Reporting Manager"}
                            {item.rmApproval?.decidedAt ? ` • ${fmtDate(item.rmApproval.decidedAt)}` : ""}
                          </Text>
                          {item.rmApproval?.remarks ? (
                            <Text style={styles.detailStepRemark}>Remark: {item.rmApproval.remarks}</Text>
                          ) : null}
                        </View>
                      )}
                      {!item.sameRmAndVp && vpStatus && vpStatus !== "NOT_REQUIRED" && (
                        <View style={[styles.detailStepCard, { marginTop: 8 }]}>
                          <View style={styles.detailStepHeader}>
                            <Text style={styles.detailStepLabel}>2. Departmental VP</Text>
                            <View style={[styles.reqStatusBadge, { backgroundColor: stepBadgeColors(vpStatus).bg }]}>
                              <Text style={[styles.reqStatusText, { color: stepBadgeColors(vpStatus).fg }]}>
                                {vpStatus}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.detailStepSub}>
                            {item.vpApproval?.decidedByName || item.vpApproval?.approverName || "Departmental VP"}
                            {item.vpApproval?.decidedAt ? ` • ${fmtDate(item.vpApproval.decidedAt)}` : ""}
                          </Text>
                          {item.vpApproval?.remarks ? (
                            <Text style={styles.detailStepRemark}>Remark: {item.vpApproval.remarks}</Text>
                          ) : null}
                          {Array.isArray(item.vpApproval?.approvers) && item.vpApproval.approvers.length > 1 && (
                            <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: "#e2e8f0", gap: 4 }}>
                              <Text style={{ fontSize: 10.5, fontWeight: "800", color: "#4338ca" }}>
                                Cross-VP Approvals ({item.vpApproval.approvers.filter((s) => String(s?.status || "").toUpperCase() === "APPROVED").length}/{item.vpApproval.approvers.length})
                              </Text>
                              {item.vpApproval.approvers.map((slot, sIdx) => {
                                const st = String(slot?.status || "PENDING").toUpperCase();
                                const sc = stepBadgeColors(st);
                                return (
                                  <View key={`w_vp_${sIdx}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                                    <View style={{ flex: 1 }}>
                                      <Text style={{ fontSize: 11, fontWeight: "700", color: "#0f172a" }}>
                                        {slot?.approverName || "Departmental VP"}
                                        {slot?.decidedAt ? ` • ${fmtDate(slot.decidedAt)}` : ""}
                                      </Text>
                                      {slot?.remarks ? (
                                        <Text style={{ fontSize: 10, color: "#475569" }}>Remark: {slot.remarks}</Text>
                                      ) : null}
                                    </View>
                                    <View style={[styles.reqStatusBadge, { backgroundColor: sc.bg }]}>
                                      <Text style={[styles.reqStatusText, { color: sc.fg }]}>{st}</Text>
                                    </View>
                                  </View>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      )}
                    </View>
                  )}

                  {reviewerRemark ? (
                    <View style={styles.detailSection}>
                      <Text style={styles.detailSectionTitle}>
                        {isTL ? "Team Lead Remark" : "Accounts / Reviewer Remark"}
                      </Text>
                      <Text style={styles.detailParagraph}>{reviewerRemark}</Text>
                    </View>
                  ) : null}

                  {proofs.length > 0 && (
                    <View style={styles.detailSection}>
                      <Text style={styles.detailSectionTitle}>
                        {isReturn ? "Return Proof Photos" : "Transfer Proof Photos"}
                      </Text>
                      <View style={styles.proofThumbRow}>
                        {proofs.map((att, idx) => {
                          const url = resolveProofImageUrl(typeof att === "string" ? att : att?.url);
                          if (!url) return null;
                          return (
                            <TouchableOpacity
                              key={`det_p_${idx}`}
                              onPress={() => {
                                setRequestDetailModal(null);
                                setPhotoPreviewModal({
                                  visible: true,
                                  uri: url,
                                  title: `${isReturn ? "Return" : "Advance"} Proof #${idx + 1}`,
                                });
                              }}
                              style={styles.proofThumbItem}
                            >
                              <Image source={{ uri: url }} style={styles.proofThumbImg} />
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  )}
                </ScrollView>
              );
            })()}

            <View style={styles.detailModalFooter}>
              {requestDetailModal?.kind === "ENHANCE" && requestDetailModal?.item?.status === "AWAITING_EMPLOYEE_ACCEPTANCE" && (
                <TouchableOpacity
                  style={[styles.submitBtn, { marginRight: 8, backgroundColor: "#4f46e5" }]}
                  disabled={acceptingId === requestDetailModal.item._id}
                  onPress={() => {
                    const targetItem = requestDetailModal.item;
                    setRequestDetailModal(null);
                    handleAcceptAdvance(targetItem);
                  }}
                >
                  <Text style={styles.submitBtnText}>Accept Advance</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.detailCloseBtn}
                onPress={() => setRequestDetailModal(null)}
              >
                <Text style={styles.detailCloseBtnText}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Centered Zoomable Image Preview Modal (works from Add/Edit Return Request AND cards) */}
      <Modal
        visible={photoPreviewModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setPhotoPreviewModal({ visible: false, uri: "", title: "" })}
      >
        <View style={styles.photoModalOverlay}>
          <View style={styles.photoModalContainer}>
            <View style={styles.photoModalHeader}>
              <Text style={styles.photoModalTitle} numberOfLines={1}>
                {photoPreviewModal.title || "Payment Proof"}
              </Text>
              <TouchableOpacity
                style={styles.photoModalCloseBtn}
                onPress={() => setPhotoPreviewModal({ visible: false, uri: "", title: "" })}
              >
                <X size={18} color="#ffffff" />
              </TouchableOpacity>
            </View>
            <View style={styles.photoModalBody}>
              {photoPreviewModal.uri ? (
                <ZoomableImage
                  key={photoPreviewModal.uri}
                  uri={resolveProofImageUrl(photoPreviewModal.uri) || photoPreviewModal.uri}
                  style={styles.photoModalImage}
                  resizeMode="contain"
                />
              ) : (
                <Text style={styles.photoModalNoImgText}>No preview available</Text>
              )}
            </View>
            <View style={styles.photoModalFooter}>
              <Text style={styles.photoModalHint}>Pinch or double-tap image to zoom</Text>
            </View>
          </View>
        </View>
      </Modal>

      <HRModuleFooter navigation={navigation} activeTab="Expense" />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f8fafc" },
  scroll: { padding: 14, paddingBottom: 90 },
  reqTopBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "#4f46e5",
    alignItems: "center",
    justifyContent: "center",
  },
  dualCardsContainer: {
    gap: 12,
    marginBottom: 14,
  },
  balanceCard: {
    backgroundColor: "#312e81",
    borderRadius: 20,
    padding: 18,
  },
  balanceCardNegative: { backgroundColor: "#991b1b" },
  balanceHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  balanceTitleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  balanceLabel: { color: "#e0e7ff", fontSize: 12, fontWeight: "700" },
  negBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.28)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  negBadgeText: { color: "#fecaca", fontSize: 10, fontWeight: "800" },
  statusBadge: {
    backgroundColor: "rgba(16,185,129,0.28)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusBadgeText: { color: "#ecfdf5", fontSize: 10, fontWeight: "800" },
  balanceValue: { color: "#ffffff", fontSize: 28, fontWeight: "800", marginTop: 8 },
  inlineBaseLimitText: {
    color: "#c7d2fe",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4,
  },
  negHint: { color: "#fecdd3", fontSize: 11, marginTop: 6, lineHeight: 16 },
  balCaption: { color: "#c7d2fe", fontSize: 11, marginTop: 4, lineHeight: 15 },
  actionBtnRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 16,
  },
  enhanceActionBtn: {
    flex: 1,
    minWidth: 135,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderWidth: 1,
    borderColor: "#e0e7ff",
  },
  enhanceIconCircle: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: "#eef2ff",
    alignItems: "center",
    justifyContent: "center",
  },
  actionTextCol: {
    flex: 1,
  },
  enhanceActionBtnText: { color: "#1e1b4b", fontSize: 12.5, fontWeight: "800" },
  returnActionBtn: {
    flex: 1,
    minWidth: 135,
    backgroundColor: "#fff1f2",
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderWidth: 1,
    borderColor: "#fecdd3",
  },
  returnActionBtnDisabled: {
    backgroundColor: "rgba(255,255,255,0.14)",
    borderColor: "rgba(255,255,255,0.22)",
  },
  returnIconCircle: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: "#ffe4e6",
    alignItems: "center",
    justifyContent: "center",
  },
  returnIconCircleDisabled: {
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  returnActionBtnText: { color: "#991b1b", fontSize: 12.5, fontWeight: "800" },
  returnActionBtnTextDisabled: { color: "#ffffff" },
  pendingBanner: {
    backgroundColor: "#fffbeb",
    borderWidth: 1,
    borderColor: "#fde68a",
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
  },
  pendingBannerTitle: { fontSize: 12, fontWeight: "800", color: "#92400e" },
  pendingBannerSub: { fontSize: 11, color: "#b45309", marginTop: 2 },
  tabRow: {
    flexDirection: "row",
    backgroundColor: "#e2e8f0",
    borderRadius: 12,
    padding: 3,
    marginBottom: 12,
  },
  tabBtn: { flex: 1, paddingVertical: 8, borderRadius: 10, alignItems: "center" },
  tabBtnActive: { backgroundColor: "#ffffff" },
  tabText: { fontSize: 11.5, fontWeight: "700", color: "#64748b" },
  tabTextActive: { color: "#1e293b", fontWeight: "800" },
  emptyBox: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 28,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    marginTop: 8,
  },
  emptyTitle: { fontSize: 14, fontWeight: "800", color: "#334155", marginTop: 8 },
  emptySub: { fontSize: 12, color: "#64748b", textAlign: "center", marginTop: 4 },
  txnCard: {
    flexDirection: "row",
    gap: 10,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    marginBottom: 8,
  },
  txnIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  txnBadgeRow: {
    flexDirection: "row",
    marginBottom: 4,
  },
  catBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  catBadgeText: {
    fontSize: 9.5,
    fontWeight: "800",
  },
  txnTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  txnType: { fontSize: 12, fontWeight: "800", color: "#0f172a" },
  txnAmount: { fontSize: 14, fontWeight: "800" },
  txnDesc: { fontSize: 12, color: "#475569", marginTop: 2 },
  txnAuditGrid: {
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: "rgba(148,163,184,0.2)",
    gap: 2,
  },
  txnBalAfter: { fontSize: 10.5, color: "#334155", fontWeight: "700" },
  txnMetaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 4,
  },
  txnDate: { fontSize: 10, color: "#94a3b8", fontWeight: "600" },
  txnRef: { fontSize: 10, color: "#64748b", fontWeight: "600" },
  pageRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    marginTop: 10,
  },
  pageBtn: {
    padding: 8,
    backgroundColor: "#ffffff",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  pageText: { fontSize: 12, fontWeight: "700", color: "#475569" },
  reqCard: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    marginBottom: 8,
  },
  reqAmount: { fontSize: 13, fontWeight: "800", color: "#0f172a" },
  reqApproved: { fontSize: 12, fontWeight: "700", color: "#059669", marginTop: 2 },
  reqRemarks: {
    fontSize: 11,
    color: "#64748b",
    marginTop: 4,
    fontStyle: "italic",
  },
  reqStatusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  reqStatusText: { fontSize: 10, fontWeight: "800" },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15,23,42,0.55)",
    justifyContent: "flex-end",
  },
  modalBox: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modalTitle: { fontSize: 16, fontWeight: "800", color: "#0f172a" },
  modalSub: {
    fontSize: 12,
    color: "#64748b",
    marginTop: 4,
    marginBottom: 12,
    fontWeight: "600",
  },
  summaryReadOnlyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  summaryReadOnlyBox: {
    flex: 1,
    minWidth: 85,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 12,
    padding: 10,
  },
  summaryReadOnlyLabel: {
    fontSize: 10.5,
    fontWeight: "700",
    color: "#64748b",
  },
  summaryReadOnlyValue: {
    fontSize: 15,
    fontWeight: "800",
    color: "#0f172a",
    marginTop: 2,
  },
  reservedHint: {
    fontSize: 11,
    color: "#b45309",
    fontWeight: "600",
    marginBottom: 6,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    marginTop: 8,
    marginBottom: 4,
  },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#0f172a",
    backgroundColor: "#f8fafc",
  },
  confirmBox: {
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 14,
    padding: 14,
    marginTop: 6,
  },
  confirmHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 6,
  },
  confirmTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: "#991b1b",
  },
  confirmDesc: {
    fontSize: 12,
    color: "#7f1d1d",
    marginBottom: 10,
  },
  confirmDetailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  confirmDetailLabel: {
    fontSize: 12,
    color: "#475569",
    fontWeight: "600",
  },
  confirmDetailValue: {
    fontSize: 12,
    color: "#0f172a",
    fontWeight: "800",
  },
  modalBtnRow: { flexDirection: "row", gap: 10, marginTop: 16 },
  proofPickerRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  proofPickerBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#c7d2fe",
    backgroundColor: "#eef2ff",
  },
  proofPickerBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#4f46e5",
  },
  proofThumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  proofThumbWrap: {
    width: 64,
    height: 64,
    borderRadius: 10,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    position: "relative",
  },
  proofThumbTouch: {
    width: "100%",
    height: "100%",
  },
  proofThumbItem: {
    width: 52,
    height: 52,
    borderRadius: 8,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#cbd5e1",
  },
  proofThumbImg: {
    width: "100%",
    height: "100%",
    resizeMode: "cover",
  },
  proofUploadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15,23,42,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  proofRemoveBtn: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "rgba(220,38,38,0.92)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 5,
    elevation: 5,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "#f1f5f9",
    alignItems: "center",
  },
  cancelBtnText: { fontSize: 13, fontWeight: "700", color: "#475569" },
  submitBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "#4f46e5",
    alignItems: "center",
  },
  submitBtnText: { fontSize: 13, fontWeight: "800", color: "#ffffff" },
  acceptBanner: {
    backgroundColor: "#ecfdf5",
    borderWidth: 1,
    borderColor: "#86efac",
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  acceptBannerTitle: { fontSize: 12.5, fontWeight: "800", color: "#065f46" },
  acceptBannerSub: { fontSize: 11, color: "#047857", marginTop: 2 },
  providerChipRow: { flexDirection: "row", marginTop: 5, marginBottom: 2 },
  providerChip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  providerChipText: { fontSize: 10.5, fontWeight: "800" },
  acceptAdvanceBtn: {
    marginTop: 10,
    backgroundColor: "#059669",
    borderRadius: 10,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  acceptAdvanceBtnText: { fontSize: 12.5, fontWeight: "800", color: "#ffffff" },
  providerToggleRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  providerToggleBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#f8fafc",
    alignItems: "center",
  },
  providerToggleBtnActive: {
    backgroundColor: "#4f46e5",
    borderColor: "#4f46e5",
  },
  providerToggleText: { fontSize: 12, fontWeight: "800", color: "#475569" },
  providerToggleTextActive: { color: "#ffffff" },
  tlPickerBox: {
    backgroundColor: "#f8fafc",
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    marginBottom: 4,
  },
  tlEmptyText: { fontSize: 11.5, color: "#b45309", fontWeight: "600", marginTop: 2 },
  tlOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#ffffff",
    marginTop: 6,
  },
  tlOptionRowSelected: {
    borderColor: "#4f46e5",
    backgroundColor: "#eef2ff",
  },
  tlRadioOuter: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: "#94a3b8",
    alignItems: "center",
    justifyContent: "center",
  },
  tlRadioOuterSelected: { borderColor: "#4f46e5" },
  tlRadioInner: { width: 9, height: 9, borderRadius: 5, backgroundColor: "#4f46e5" },
  tlOptionName: { fontSize: 12.5, fontWeight: "800", color: "#0f172a" },
  tlOptionMeta: { fontSize: 10.5, color: "#64748b", marginTop: 1 },
  pendingActionRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 10,
  },
  editReqBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "#eef2ff",
    borderWidth: 1,
    borderColor: "#c7d2fe",
  },
  editReqBtnText: { fontSize: 12, fontWeight: "700", color: "#4338ca" },
  deleteReqBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
  },
  deleteReqBtnText: { fontSize: 12, fontWeight: "700", color: "#dc2626" },
  photoModalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.88)",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  photoModalContainer: {
    width: "100%",
    maxHeight: "85%",
    backgroundColor: "#0f172a",
    borderRadius: 20,
    overflow: "hidden",
  },
  photoModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.1)",
  },
  photoModalTitle: { fontSize: 13, fontWeight: "800", color: "#ffffff", flex: 1, marginRight: 8 },
  photoModalCloseBtn: { padding: 6, borderRadius: 8, backgroundColor: "rgba(255,255,255,0.12)" },
  photoModalBody: {
    width: "100%",
    height: 380,
    backgroundColor: "#020617",
    alignItems: "center",
    justifyContent: "center",
  },
  photoModalImage: { width: "100%", height: "100%" },
  photoModalNoImgText: { fontSize: 12, color: "#94a3b8" },
  photoModalFooter: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.08)",
  },
  photoModalHint: { fontSize: 11, color: "#94a3b8", fontWeight: "600" },
  viewDetailsPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: "#eef2ff",
  },
  viewDetailsPillText: { fontSize: 11, fontWeight: "700", color: "#4f46e5" },
  detailModalBox: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 18,
    maxHeight: "86%",
  },
  detailScroll: { maxHeight: 460 },
  detailStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 12,
    flexWrap: "wrap",
  },
  detailAmountGrid: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },
  detailAmountCard: {
    flex: 1,
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 12,
    padding: 10,
  },
  detailAmountLabel: { fontSize: 10.5, fontWeight: "700", color: "#64748b" },
  detailAmountValue: { fontSize: 15, fontWeight: "800", marginTop: 3 },
  detailSection: {
    backgroundColor: "#f8fafc",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 12,
    padding: 11,
    marginBottom: 10,
  },
  detailSectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: "#475569",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    marginBottom: 6,
  },
  detailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  detailKey: { fontSize: 11.5, fontWeight: "600", color: "#64748b" },
  detailVal: { fontSize: 11.5, fontWeight: "700", color: "#0f172a", flex: 1, textAlign: "right" },
  detailParagraph: { fontSize: 12.5, color: "#1e293b", lineHeight: 18 },
  detailStepCard: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 10,
    padding: 9,
  },
  detailStepHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  detailStepLabel: { fontSize: 12, fontWeight: "800", color: "#0f172a" },
  detailStepSub: { fontSize: 11, color: "#475569", marginTop: 4 },
  detailStepRemark: { fontSize: 11, color: "#334155", marginTop: 3, fontStyle: "italic" },
  detailModalFooter: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#f1f5f9",
  },
  detailCloseBtn: {
    flex: 1,
    backgroundColor: "#f1f5f9",
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  detailCloseBtnText: { fontSize: 13, fontWeight: "800", color: "#334155" },
});

export default PettyCashWalletScreen;
