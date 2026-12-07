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
  getClaimConfig: (mode = "NORMAL") => call(() => api.get("/expense/claim-config", { params: { mode } })),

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
   * Upload of one receipt / proof (camera photo or gallery image).
   * Works reliably on both Web (Blob / base64) and Native (FormData).
   * onProgress(0..100) drives the per-file progress bar.
   */
  uploadFile: async ({ uri, name, type, file, base64, geoTag }, onProgress, purpose = "receipt") => {
    try {
      const fileName = name || `proof_${Date.now()}.jpg`;
      const mimeType = type || "image/jpeg";

      // Method 1: Direct JSON base64 upload for images (reliable on all platforms, zero multipart boundary or network errors)
      const isImg = !mimeType || mimeType.startsWith("image/");
      let b64 = isImg ? (base64 || (uri && uri.startsWith("data:image") ? uri : null)) : null;
      if (isImg && !b64 && uri && Platform.OS !== "web") {
        try {
          if (typeof FileSystem !== "undefined" && FileSystem && typeof FileSystem.readAsStringAsync === "function") {
            b64 = await FileSystem.readAsStringAsync(uri, { encoding: "base64" });
          }
        } catch {
          // ignore read error
        }
      }

      if (b64) {
        const payloadImage = b64.startsWith("data:") ? b64 : `data:${mimeType};base64,${b64}`;
        const b64Res = await call(() =>
          api.post("/expense/uploads/base64", {
            image: payloadImage,
            name: fileName,
            ...(geoTag ? { geoTag } : {}),
          })
        );
        if (b64Res.success && b64Res.data?.url) {
          if (onProgress) onProgress(100);
          return b64Res;
        }
      }

      // Method 2: Fallback to Multipart FormData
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
      if (geoTag) form.append("geoTag", JSON.stringify(geoTag));

      return await call(() =>
        api.post("/expense/uploads", form, {
          headers: { "Content-Type": "multipart/form-data" },
          timeout: 120000,
          onUploadProgress: (e) => {
            if (onProgress && e.total) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
          },
        })
      );
    } catch (err) {
      return toResult(err);
    }
  },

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
  getMyClaims: async (status = "ALL") => {
    const res = await call(() => api.get("/expense/claims/my", { params: { status } }));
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
