import api from "../../../../api/axios";
import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";

/**
 * Expense module API. Mutating calls return `{ success, data, message, errors, status, network }`
 * so screens can show field-level server validation (`errors[]`) and detect network failures.
 */

const toResult = (err) => ({
  success: false,
  status: err.response?.status || 0,
  network: !err.response, // no HTTP response => connectivity / timeout
  message:
    err.response?.data?.message ||
    (!err.response ? "Network problem. Please check your internet connection and retry." : err.message),
  errors: err.response?.data?.errors || [],
});

const call = async (fn) => {
  try {
    const res = await fn();
    return { success: true, status: res.status, ...res.data };
  } catch (err) {
    return toResult(err);
  }
};

/** Unique per form submission; reused on retry so the server never creates two claims. */
export const newRequestId = () =>
  `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;

export const expenseApi = {
  getActivePolicy: async () => {
    try {
      const res = await api.get("/expense/policies/active");
      return res.data?.data || null;
    } catch {
      return null;
    }
  },

  /** Types + limits for the NORMAL or LODGING form. */
  getClaimConfig: (mode = "NORMAL", coords = null) =>
    call(() =>
      api.get("/expense/claim-config", {
        params: {
          mode,
          ...(coords?.lat != null && coords?.lng != null ? { lat: coords.lat, lng: coords.lng } : {}),
        },
      })
    ),

  /** Outstation status + near-workplace close prompt state (Dashboard, Attendance, Claims). */
  getOutstationStatus: (coords = null) =>
    call(() =>
      api.get("/expense/outstation-status", {
        params: coords?.lat != null && coords?.lng != null ? { lat: coords.lat, lng: coords.lng } : {},
      })
    ),

  /** Employee confirms "Yes, Close Outstation" from the near-workplace popup. */
  closeOutstationStatus: (coords = null) =>
    call(() => api.post("/expense/outstation-status/close", coords || {})),

  /** Employee taps "No, I'm Still Outstation" on the near-workplace popup. */
  dismissOutstationPrompt: () =>
    call(() => api.post("/expense/outstation-status/dismiss-prompt")),

  /** Employee submits an Outstation conversion request (when distance >= dynamic requestDistanceKm). */
  submitOutstationRequest: (payload) =>
    call(() => api.post("/expense/outstation-requests", payload)),

  /** Employee's own Outstation requests history. */
  getMyOutstationRequests: () =>
    call(() => api.get("/expense/outstation-requests/my")),

  /** Reporting Manager's team Outstation requests (Mobile Other Approvals). */
  getTeamOutstationRequests: (status = "PENDING") =>
    call(() => api.get("/expense/outstation-requests/team", { params: { status } })),

  /** Reporting Manager approves an Outstation request. */
  approveOutstationRequest: (id, remarks = "") =>
    call(() => api.post(`/expense/outstation-requests/${id}/approve`, { remarks })),

  /** Reporting Manager rejects an Outstation request (remarks required). */
  rejectOutstationRequest: (id, remarks) =>
    call(() => api.post(`/expense/outstation-requests/${id}/reject`, { remarks })),

  getTypes: async () => {
    try {
      const res = await api.get("/expense/types");
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  getEmployees: async (search = "") => {
    try {
      const res = await api.get("/expense/employees", { params: { search, limit: 500 } });
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  /** Existing customer master (searchable). Falls back to free text in the UI. */
  searchCustomers: async (search = "") => {
    try {
      const res = await api.get("/customers", { params: { search, limit: 50 } });
      const list = res.data?.data?.data || res.data?.data || res.data?.customers || [];
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  },

  /** Destination city master (expense city classification). */
  getCities: async () => {
    try {
      const res = await api.get("/expense/cities");
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  getTravelModes: async () => {
    try {
      const res = await api.get("/expense/travel-modes");
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  /**
   * Upload of one receipt / proof (camera photo, gallery image, or PDF document).
   * Preserves PDFs as raw `.pdf` files in Cloudinary (`gatimaan/documents`) — never converted to `.webp`.
   * Works reliably on both Web (Blob / FormData) and Native (Base64 JSON / FormData).
   * Supports idempotent retries via `clientUploadId` and live progress via `onProgress(0..100)`.
   */
  uploadFile: async (
    { uri, name, type, file, base64, geoTag, clientUploadId, relatedModule, relatedClaimId, pdfOnly },
    onProgress,
    purpose = "receipt"
  ) => {
    try {
      const rawName = String(name || "").trim();
      const rawType = String(type || "").trim().toLowerCase();
      const isPdf = rawType === "application/pdf" || rawName.toLowerCase().endsWith(".pdf");
      const mimeType = isPdf ? "application/pdf" : (rawType || "image/jpeg");
      const fileName = rawName
        ? (isPdf && !rawName.toLowerCase().endsWith(".pdf") ? `${rawName}.pdf` : rawName)
        : `proof_${Date.now()}.${isPdf ? "pdf" : "jpg"}`;

      // Fast path for native images: send binary multipart FormData first (25-33% smaller than base64 JSON, skips backend JSON/XSS scan)
      const isImg = mimeType.startsWith("image/");
      let triedNativeMultipart = false;
      if (isImg && Platform.OS !== "web" && uri && !uri.startsWith("data:")) {
        triedNativeMultipart = true;
        const fastForm = new FormData();
        fastForm.append("file", {
          uri: Platform.OS === "android" ? uri : uri.replace("file://", ""),
          name: fileName,
          type: mimeType,
        });
        fastForm.append("purpose", purpose);
        if (clientUploadId) fastForm.append("clientUploadId", String(clientUploadId));
        if (relatedModule) fastForm.append("relatedModule", String(relatedModule));
        if (relatedClaimId) fastForm.append("relatedClaimId", String(relatedClaimId));
        if (geoTag) fastForm.append("geoTag", JSON.stringify(geoTag));

        const fastRes = await call(() =>
          api.post("/expense/uploads", fastForm, {
            headers: { "Content-Type": "multipart/form-data" },
            timeout: 120000,
            onUploadProgress: (e) => {
              if (onProgress && e.total) {
                onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
              }
            },
          })
        );
        if (fastRes.success && fastRes.data?.url) {
          if (onProgress) onProgress(100);
          return fastRes;
        }
        if (fastRes.status >= 400 && fastRes.status < 500) {
          return fastRes;
        }
      }

      // Method 1 (Primary for PDFs/data URIs, fallback for native images): JSON base64 upload
      const canUseBase64 = isImg || (isPdf && Platform.OS !== "web");
      let b64 = canUseBase64
        ? (base64 || (uri && uri.startsWith("data:") ? uri : null))
        : null;
      if (canUseBase64 && !b64 && uri && Platform.OS !== "web") {
        try {
          if (typeof FileSystem !== "undefined" && FileSystem && typeof FileSystem.readAsStringAsync === "function") {
            if (onProgress) onProgress(5);
            b64 = await FileSystem.readAsStringAsync(uri, { encoding: "base64" });
            if (onProgress) onProgress(15);
          }
        } catch {
          // ignore read error — fall through to multipart FormData
        }
      }

      if (b64) {
        const payloadData = b64.startsWith("data:") ? b64 : `data:${mimeType};base64,${b64}`;
        const b64Res = await call(() =>
          api.post(
            "/expense/uploads/base64",
            {
              image: payloadData,
              name: fileName,
              type: mimeType,
              purpose,
              ...(clientUploadId ? { clientUploadId } : {}),
              ...(relatedModule ? { relatedModule } : {}),
              ...(relatedClaimId ? { relatedClaimId } : {}),
              ...(pdfOnly ? { pdfOnly: true } : {}),
              ...(!isPdf && geoTag ? { geoTag } : {}),
            },
            {
              timeout: 120000,
              onUploadProgress: (e) => {
                if (onProgress && e.total) {
                  onProgress(Math.min(98, Math.max(15, Math.round((e.loaded / e.total) * 100))));
                }
              },
            }
          )
        );
        if (b64Res.success && b64Res.data?.url) {
          if (onProgress) onProgress(100);
          return b64Res;
        }
        // Do not retry validation/auth errors (4xx), or repeat multipart if we already tried it first
        if ((b64Res.status >= 400 && b64Res.status < 500) || triedNativeMultipart) {
          return b64Res;
        }
      }

      // Method 2: Multipart FormData (primary for Web, fallback for Native)
      const form = new FormData();
      if (Platform.OS === "web" || (typeof window !== "undefined" && typeof document !== "undefined")) {
        let blob = file;
        if (!blob && uri && (uri.startsWith("blob:") || uri.startsWith("data:"))) {
          try {
            const resp = await fetch(uri);
            blob = await resp.blob();
          } catch {
            // ignore fetch blob error
          }
        }
        if (blob instanceof Blob) {
          form.append("file", blob, fileName);
        }
      } else {
        form.append("file", {
          uri: Platform.OS === "android" ? uri : uri.replace("file://", ""),
          name: fileName,
          type: mimeType,
        });
      }
      form.append("purpose", purpose);
      if (clientUploadId) form.append("clientUploadId", String(clientUploadId));
      if (relatedModule) form.append("relatedModule", String(relatedModule));
      if (relatedClaimId) form.append("relatedClaimId", String(relatedClaimId));
      if (pdfOnly) form.append("pdfOnly", "true");
      if (!isPdf && geoTag) form.append("geoTag", JSON.stringify(geoTag));

      const res = await call(() =>
        api.post("/expense/uploads", form, {
          headers: { "Content-Type": "multipart/form-data" },
          timeout: 120000,
          onUploadProgress: (e) => {
            if (onProgress && e.total) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
          },
        })
      );
      if (res.success && onProgress) onProgress(100);
      return res;
    } catch (err) {
      return toResult(err);
    }
  },

  /** Get stored document metadata (authenticated + RBAC). */
  getDocument: (documentId) => call(() => api.get(`/expense/uploads/documents/${documentId}`)),

  /** Request a fresh short-lived HMAC-signed preview URL for a stored PDF/document. */
  getDocumentPreviewUrl: (documentId, { download = false } = {}) =>
    call(() =>
      api.post(`/expense/uploads/documents/${documentId}/preview-url`, {
        download: Boolean(download),
      })
    ),

  /** Delete a document consistently from Cloudinary and MongoDB. */
  deleteDocument: (documentId) =>
    call(() => api.delete(`/expense/uploads/documents/${documentId}`)),

  uploadProof: async (base64Image, name = "proof") => {
    try {
      const res = await api.post("/expense/uploads/base64", { image: base64Image, name });
      return res.data?.data || null;
    } catch {
      return null;
    }
  },

  resolveCity: async (city) => {
    try {
      const res = await api.get(`/expense/cities/${encodeURIComponent(city)}`);
      return res.data?.data || { city, cityClass: "C" };
    } catch {
      return { city, cityClass: "C" };
    }
  },

  /**
   * Travel modes / subtypes with the logged-in employee's entitlement hints.
   * -> { data: { modes, employee, travelEntitlementsConfigured } }
   */
  getTravelConfig: (destinationCity = "") =>
    call(() => api.get("/expense/travel-config", { params: { destinationCity } })),

  /**
   * Remaining shared food entitlement for a lodging date range (informational; server is authoritative).
   * payload: { fromDate, toDate, employeeIds, destinationCity, claimId? }
   */
  getFoodEntitlement: (payload) => call(() => api.post("/expense/claims/food-entitlement", payload)),

  /** Server-side validation + calculation without saving (review step). */
  previewClaim: (payload) => call(() => api.post("/expense/claims/preview", payload)),

  /** payload.submit = true creates + submits in one idempotent request. */
  createClaim: (payload) => call(() => api.post("/expense/claims", payload)),

  updateClaim: (id, payload) => call(() => api.put(`/expense/claims/${id}`, payload)),

  deleteClaim: (id) => call(() => api.delete(`/expense/claims/${id}`)),

  submitClaim: (id) => call(() => api.post(`/expense/claims/${id}/submit`)),

  /** Approver picker: kind = FULL_PAYMENT | OTHER_EXPENSE; authority = DEPARTMENTAL_VP | REPORTING_MANAGER. */
  getApprovers: async (kind, search = "", amount = undefined, excludeIds = undefined, authority = undefined) => {
    try {
      const params = { kind, search };
      if (authority) {
        params.authority = authority;
      }
      if (amount !== undefined && amount !== null && amount !== "") {
        params.amount = amount;
      }
      if (excludeIds !== undefined && excludeIds !== null) {
        const cleanExclude = Array.isArray(excludeIds)
          ? excludeIds.filter(Boolean).join(",")
          : String(excludeIds).trim();
        if (cleanExclude) {
          params.excludeIds = cleanExclude;
        }
      }
      const res = await api.get("/expense/approvers", { params });
      const list = Array.isArray(res.data?.data) ? [...res.data.data] : [];
      if (res.data?.defaultApprover) {
        list.defaultApprover = res.data.defaultApprover;
      }
      if (Array.isArray(res.data?.defaultApprovers)) {
        list.defaultApprovers = res.data.defaultApprovers;
      }
      if (res.data?.defaultApproverRole) {
        list.defaultApproverRole = res.data.defaultApproverRole;
      }
      if (res.data?.defaultApproverRoleLabel) {
        list.defaultApproverRoleLabel = res.data.defaultApproverRoleLabel;
      }
      if (Array.isArray(res.data?.approvalLimitRules)) {
        list.approvalLimitRules = res.data.approvalLimitRules;
      }
      if (res.data?.directLimit !== undefined) {
        list.directLimit = res.data.directLimit;
      }
      if (res.data?.matchedRule) {
        list.matchedRule = res.data.matchedRule;
      }
      if (Array.isArray(res.data?.exceededRules)) {
        list.exceededRules = res.data.exceededRules;
      }
      return list;
    } catch {
      return [];
    }
  },

  /** Claims assigned to me for approval. status: PENDING | DECIDED -> { data, pendingCount, isApprover } */
  getMyApprovals: (status = "PENDING") => call(() => api.get("/expense/approvals", { params: { status } })),

  approveClaim: (id, remarks = "") => call(() => api.post(`/expense/claims/${id}/approve`, { remarks, reason: remarks, adminNote: remarks })),

  rejectApproval: (id, reason) => call(() => api.post(`/expense/claims/${id}/approval-reject`, { reason, remarks: reason, rejectionReason: reason, adminNote: reason })),

  /** After a timeout: did the claim with this request id reach the server? */
  findByRequestId: (requestId) => call(() => api.get(`/expense/claims/by-request/${encodeURIComponent(requestId)}`)),

  /** status: ALL | PENDING | SUBMITTED | APPROVED | REJECTED | PAID | LOCKED */
  getMyClaims: async (status = "ALL", params = {}) => {
    const res = await call(() => api.get("/expense/claims/my", { params: { status, ...params } }));
    return res;
  },

  getClaimById: async (id) => {
    try {
      const res = await api.get(`/expense/claims/${id}`);
      return res.data?.data || null;
    } catch {
      return null;
    }
  },

  getClaimPdfUrl: (id) => {
    const base = api.defaults.baseURL || "";
    return `${base}/expense/claims/${encodeURIComponent(id)}/pdf`;
  },

  getClaimAudit: async (claimId) => {
    try {
      const res = await api.get("/expense/audit", { params: { claimId, limit: 100 } });
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  getEntitlements: async () => {
    try {
      const res = await api.get("/expense/entitlements");
      return res.data?.data || [];
    } catch {
      return [];
    }
  },

  /** Petty Cash Wallet (employee portal: always scoped to logged-in employee on server). */
  getMyPettyCashWallet: () => call(() => api.get("/expense/petty-cash/wallet")),
  getMyPettyCashTransactions: (params = {}) => call(() => api.get("/expense/petty-cash/transactions", { params })),
  getPettyCashAdvanceProviders: () => call(() => api.get("/expense/petty-cash/advance-providers")),
  getMyPettyCashRequests: () => call(() => api.get("/expense/petty-cash/requests")),
  createPettyCashRequest: (payload) => call(() => api.post("/expense/petty-cash/requests", payload)),
  updatePettyCashRequest: (id, payload) => call(() => api.put(`/expense/petty-cash/requests/${id}`, payload)),
  deletePettyCashRequest: (id) => call(() => api.delete(`/expense/petty-cash/requests/${id}`)),
  acceptPettyCashRequest: (id) => call(() => api.post(`/expense/petty-cash/requests/${id}/accept`)),
  getMyPettyCashReturnRequests: () => call(() => api.get("/expense/petty-cash/return-requests")),
  createPettyCashReturnRequest: (payload) => call(() => api.post("/expense/petty-cash/return-requests", payload)),
  updatePettyCashReturnRequest: (id, payload) => call(() => api.put(`/expense/petty-cash/return-requests/${id}`, payload)),
  deletePettyCashReturnRequest: (id) => call(() => api.delete(`/expense/petty-cash/return-requests/${id}`)),

  /** Team Lead Petty Cash Advance & Return approvals (mobile Other Approvals). */
  getTeamLeadPettyCashRequests: (status = "PENDING") =>
    call(() => api.get("/expense/petty-cash/team-lead/requests", { params: { status } })),
  submitTeamLeadPettyCashAdvance: (id, payload) =>
    call(() => api.post(`/expense/petty-cash/team-lead/requests/${id}/submit`, payload)),
  rejectTeamLeadPettyCashAdvance: (id, remarks) =>
    call(() => api.post(`/expense/petty-cash/team-lead/requests/${id}/reject`, { remarks })),
  getTeamLeadPettyCashReturnRequests: (status = "PENDING") =>
    call(() => api.get("/expense/petty-cash/team-lead/return-requests", { params: { status } })),
  approveTeamLeadPettyCashReturn: (id, payload) =>
    call(() => api.post(`/expense/petty-cash/team-lead/return-requests/${id}/approve`, payload)),
  rejectTeamLeadPettyCashReturn: (id, remarks) =>
    call(() => api.post(`/expense/petty-cash/team-lead/return-requests/${id}/reject`, { remarks })),

  /** Early Punch-Out approvals (Reporting Manager in Other Approvals). */
  getEarlyPunchOutApprovals: (status = "PENDING") =>
    call(() => api.get("/attendance/early-punchout-approvals", { params: { status } })),
  decideEarlyPunchOut: (id, action, remarks) =>
    call(() => api.post(`/attendance/early-punchout-approvals/${id}/decide`, { action, remarks })),

  /** Sunday & Holiday Work Pay approvals (Dept. VP in Other Approvals -> adds Half-Day or Full-Day pay in Payroll). */
  getHolidayWorkApprovals: (status = "PENDING") =>
    call(() => api.get("/attendance/holiday-work-approvals", { params: { status } })),
  decideHolidayWorkPay: (id, action, remarks, payType) =>
    call(() => api.post(`/attendance/holiday-work-approvals/${id}/decide`, { action, remarks, ...(payType ? { payType } : {}) })),

  /** Workplace Break start approvals (Reporting Manager in Other Approvals). */
  getBreakApprovals: (status = "PENDING") =>
    call(() => api.get("/attendance/break-approvals", { params: { status } })),
  decideBreakRequest: (attendanceId, breakId, action, remarks = "") =>
    call(() => api.post(`/attendance/break-approvals/${attendanceId}/${breakId}/decide`, { action, remarks })),

  /** Enhanced Petty Cash Return, Defer Approvals (Other Approvals) & Daily Penalty. */
  getMyEnhancedPettyCash: () => call(() => api.get("/expense/petty-cash/enhanced")),
  getReportingManagerDeferRequests: (status = "PENDING") =>
    call(() => api.get("/expense/petty-cash/defer-requests/approvals", { params: { status } })),
  approveEnhancedDeferRequest: (id, remarks = "") =>
    call(() => api.post(`/expense/petty-cash/defer-requests/${id}/approve`, { remarks })),
  rejectEnhancedDeferRequest: (id, remarks) =>
    call(() => api.post(`/expense/petty-cash/defer-requests/${id}/reject`, { remarks })),

  /** Company Petty Cash Enhancement 2-level approvals (1. Reporting Manager -> 2. Dept. VP -> Accounts Admin). */
  getEnhancementApprovals: (status = "PENDING") =>
    call(() => api.get("/expense/petty-cash/enhancement-approvals", { params: { status } })),
  approveEnhancementStep: (id, remarks = "") =>
    call(() => api.post(`/expense/petty-cash/enhancement-approvals/${id}/approve`, { remarks })),
  rejectEnhancementStep: (id, remarks) =>
    call(() => api.post(`/expense/petty-cash/enhancement-approvals/${id}/reject`, { remarks })),

};

export default expenseApi;
