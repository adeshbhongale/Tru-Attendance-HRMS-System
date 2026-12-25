import api from '../../../api/axios';

// Shared error normalizer so every caller receives { success, message, ...data }
const toResult = (err) => ({
  success: false,
  message: (err && err.response && err.response.data && err.response.data.message) || (err && err.message) || 'Request failed.',
});

const materialApi = {
  // ===================== Dashboard & Metrics =====================
  getDashboardMetrics: async () => {
    try {
      const [txnRes, barcodeRes] = await Promise.all([
        api.get('/transactions', { params: { limit: 100 } }),
        api.get('/barcodes/my-active').catch(() => null),
      ]);
      const txns = Array.isArray(txnRes.data && txnRes.data.data) ? txnRes.data.data : (Array.isArray(txnRes.data) ? txnRes.data : []);
      const activeStatuses = [
        'submitted', 'tl_approved', 'mgt_approved',
        'ready_for_dispatch', 'ready_for_dispatch_checklist', 'ready_for_return_checklist',
        'store_accepted', 'handler_assigned', 'dispatched', 'active', 'partially_returned'
      ];
      const activeRequests = txns.filter(t => activeStatuses.includes(t.status)).length;
      const pendingApprovals = txns.filter(t => ['submitted', 'tl_approved'].includes(t.status)).length;
      const dispatchedCount = txns.filter(t => t.status === 'dispatched').length;
      const activeBarcodes = Array.isArray(barcodeRes?.data?.data) ? barcodeRes.data.data : [];
      const barcodesInHand = typeof barcodeRes?.data?.count === 'number'
        ? barcodeRes.data.count
        : activeBarcodes.length;
      return {
        success: true,
        data: {
          activeRequests,
          barcodesInHand,
          pendingApprovals,
          dispatchedCount,
          recentTransactions: txns.slice(0, 5)
        }
      };
    } catch (err) {
      return {
        success: false,
        message: toResult(err).message,
        data: { activeRequests: 0, barcodesInHand: 0, pendingApprovals: 0, dispatchedCount: 0, recentTransactions: [] }
      };
    }
  },

  // ===================== Tally Prime Live Integration =====================
  // GET /api/tally/inventory -> { success, materials:[{name,unit,stock,price,group,category}], message }
  getTallyInventory: async () => {
    try {
      const res = await api.get('/tally/inventory');
      return res.data;
    } catch (err) {
      console.warn('Tally 9000 server query error:', err.message);
      return {
        success: false,
        materials: [],
        message: (err.response && err.response.data && err.response.data.message) || err.message || 'Tally Prime server is offline or unreachable.',
      };
    }
  },

  // GET /api/barcodes/tally/customers -> { success, customers:["..."] } (Sundry Debtors ledger)
  getTallyCustomers: async () => {
    try {
      const res = await api.get('/barcodes/tally/customers');
      return res.data;
    } catch (err) {
      return { success: false, customers: [], message: toResult(err).message };
    }
  },

  // POST /api/tally/pending-sync/:id/retry -> Retry syncing an offline Tally voucher
  retryPendingTallyVoucher: async (queueId) => {
    try {
      const res = await api.post(`/tally/pending-sync/${queueId}/retry`);
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message };
    }
  },

  // POST /api/tally/pending-sync/run -> Trigger sync for all pending offline Tally vouchers
  runPendingTallySync: async () => {
    try {
      const res = await api.post('/tally/pending-sync/run', { retryFailed: true });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message };
    }
  },

  // ===================== Product Master & Customer Master =====================
  // GET /api/products?view=slim&limit=2000 -> Product Master items (image, name, uom, partNo, hsnCode, rate)
  getMasterProducts: async (params = {}) => {
    try {
      const res = await api.get('/products', {
        params: { view: 'slim', limit: 2000, ...params },
      });
      const list = Array.isArray(res.data?.data)
        ? res.data.data
        : (Array.isArray(res.data?.products) ? res.data.products : (Array.isArray(res.data) ? res.data : []));
      return {
        success: true,
        products: list,
        total: res.data?.total ?? list.length,
      };
    } catch (err) {
      return { success: false, products: [], message: toResult(err).message };
    }
  },

  // GET /api/customers?view=slim&limit=2000 -> Customer Master list (active customers)
  getMasterCustomers: async (params = {}) => {
    try {
      const res = await api.get('/customers', {
        params: { view: 'slim', limit: 2000, ...params },
      });
      const list = Array.isArray(res.data?.data)
        ? res.data.data
        : (Array.isArray(res.data?.customers) ? res.data.customers : (Array.isArray(res.data) ? res.data : []));
      return {
        success: true,
        customers: list,
        total: res.data?.total ?? list.length,
      };
    } catch (err) {
      return { success: false, customers: [], message: toResult(err).message };
    }
  },

  // ===================== Transactions =====================
  getTransactions: async (params = {}) => {
    try {
      const { tab, status, ...rest } = params;
      const queryParams = {
        ...rest,
        status: status || tab || 'all',
        ...(tab ? { tab } : {}),
      };
      const res = await api.get('/transactions', { params: queryParams });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingTransactions: async () => {
    try {
      const res = await api.get('/transactions', { params: { tab: 'pending' } });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getTransactionById: async (id) => {
    try {
      const res = await api.get(`/transactions/${id}`);
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message };
    }
  },

  // POST /api/transactions (simplified RDC sourcing request)
  createTransaction: async (payload) => {
    try {
      const res = await api.post('/transactions', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/transactions/:id (edit material request)
  updateTransaction: async (id, payload) => {
    try {
      const res = await api.put(`/transactions/${id}`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // DELETE /api/transactions/:id (delete material request)
  deleteTransaction: async (id) => {
    try {
      const res = await api.delete(`/transactions/${id}`);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/transactions/:id/approve
  approveTransaction: async (id, remarks = '') => {
    try {
      const res = await api.put(`/transactions/${id}/approve`, { remarks });
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/transactions/:id/reject  (body key MUST be `reason`)
  rejectTransaction: async (id, reason = '') => {
    try {
      const res = await api.put(`/transactions/${id}/reject`, { reason });
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/transactions/:id/store-accept
  storeAcceptTransaction: async (id) => {
    try {
      const res = await api.put(`/transactions/${id}/store-accept`);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/transactions/:id/assign-handler  (also used for handler-to-handler job transfer)
  assignHandler: async (id, payload) => {
    try {
      const res = await api.put(`/transactions/${id}/assign-handler`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/transactions/:transactionId/store-dispatch
  dispatchTransaction: async (id, payload) => {
    try {
      const res = await api.post(`/transactions/${id}/store-dispatch`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PATCH /api/transactions/:id/handler-action  (actionType: collect | dispatch | decline | send_to_store | accept_transfer)
  handlerAction: async (id, payload) => {
    try {
      const res = await api.patch(`/transactions/${id}/handler-action`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PATCH /api/transactions/:id/receive  (receiverGeo{lat,lng,address}, materialCondition, remarks, photo, receipts)
  receiveTransaction: async (id, payload) => {
    try {
      const res = await api.patch(`/transactions/${id}/receive`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PATCH /api/transactions/:id/reject-receipt  ({ reason })
  rejectReceipt: async (id, reason = '') => {
    try {
      const res = await api.patch(`/transactions/${id}/reject-receipt`, { reason });
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // GET /api/transactions/:id/workflow-context
  getWorkflowContext: async (id = 'new') => {
    try {
      const res = await api.get(`/transactions/${id}/workflow-context`);
      return res.data;
    } catch (err) {
      return {
        success: false,
        message: toResult(err).message,
        context: null,
      };
    }
  },

  // ===================== Barcodes & Store Stock =====================
  // GET /api/barcodes/store-available?materialName=
  getStoreAvailableBarcodes: async (materialName) => {
    try {
      const res = await api.get('/barcodes/store-available', { params: { materialName } });
      return res.data;
    } catch (err) {
      return { success: false, barcodes: [] };
    }
  },

  getBarcodes: async (params = {}) => {
    try {
      const res = await api.get('/barcodes', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  // GET /api/barcodes/my-active -> { success, count, data:[...] }
  getMyActiveBarcodes: async () => {
    try {
      const res = await api.get('/barcodes/my-active');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, count: 0, data: [] };
    }
  },

  // GET /api/barcodes/transaction/:transactionId -> { success, barcodes:[...] }
  getBarcodesByTransaction: async (transactionId) => {
    try {
      const res = await api.get(`/barcodes/transaction/${transactionId}`);
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, barcodes: [] };
    }
  },
  getTransactionBarcodes: function (transactionId) { return this.getBarcodesByTransaction(transactionId); },

  // GET /api/barcodes/:barcode
  getBarcodeDetail: async (barcodeStr) => {
    try {
      const res = await api.get(`/barcodes/${barcodeStr}`);
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message };
    }
  },
  getBarcodeDetails: function (barcodeStr) { return this.getBarcodeDetail(barcodeStr); },

  // ===================== Barcode Movement Actions =====================
  // POST /api/barcodes/transfer
  transferBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/transfer', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/handle-transfer  ({transferId, action:'accept'|'reject', reason, gps})
  handleTransfer: async (payload) => {
    try {
      const res = await api.post('/barcodes/handle-transfer', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/split-request ({barcode, requestedMaterialName, reason, gps, photos})
  splitBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/split-request', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/split-requests/:requestId/accept ({storeRemark, godown})
  acceptSplit: async (requestId, payload = {}) => {
    try {
      const res = await api.post(`/barcodes/split-requests/${requestId}/accept`, payload);
      return res.data;
    } catch (err) {
      if (err?.response?.status === 404) {
        try {
          const fallbackRes = await api.post('/barcodes/split-requests/accept', { requestId, ...payload });
          return fallbackRes.data;
        } catch (err2) {
          return toResult(err2);
        }
      }
      return toResult(err);
    }
  },

  // POST /api/barcodes/approve-split ({requestId, action, newBarcode, quantity, unit, price, rate, godown, storeRemark, reason, phase})
  approveSplit: async (payload) => {
    try {
      const res = await api.post('/barcodes/approve-split', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/merge-request ({mergeBarcodes, parentBarcodeMode, selectedParentBarcode, requestedMaterialName, reason, gps, photos})
  mergeBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/merge-request', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/merge-requests/:requestId/accept ({storeRemark, godown})
  acceptMerge: async (requestId, payload = {}) => {
    try {
      const res = await api.post(`/barcodes/merge-requests/${requestId}/accept`, payload);
      return res.data;
    } catch (err) {
      if (err?.response?.status === 404) {
        try {
          const fallbackRes = await api.post('/barcodes/accept-merge', { requestId, ...payload });
          return fallbackRes.data;
        } catch (err2) {
          return toResult(err2);
        }
      }
      return toResult(err);
    }
  },

  // POST /api/barcodes/approve-merge ({requestId, action, newBarcode, storeRemark, reason})
  approveMerge: async (payload) => {
    try {
      const res = await api.post('/barcodes/approve-merge', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/exchange-request ({oldBarcode, warrantyReason, newBarcode, photos, gps})
  exchangeBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/exchange-request', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/exchange-requests/:requestId/accept ({storeRemark, godown})
  acceptExchange: async (requestId, payload = {}) => {
    try {
      const res = await api.post(`/barcodes/exchange-requests/${requestId}/accept`, payload);
      return res.data;
    } catch (err) {
      if (err?.response?.status === 404) {
        try {
          const fallbackRes = await api.post('/barcodes/exchange-requests/accept', { requestId, ...payload });
          return fallbackRes.data;
        } catch (err2) {
          return toResult(err2);
        }
      }
      return toResult(err);
    }
  },

  // POST /api/barcodes/exchange-requests/:requestId/respond ({action:'accept'|'reject', newBarcode, storeRemark, reason})
  respondExchange: async (requestId, payload) => {
    try {
      const res = await api.post(`/barcodes/exchange-requests/${requestId}/respond`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },


  // POST /api/barcodes/close-request ({barcode, documentType:'DC Internal'|'DC FOC'|'Invoice', remarks, managementApprover, customerName, photos, gps, documents})
  convertBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/close-request', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/close-requests/:requestId/respond ({action, rejectionReason, storeRemark})
  respondCloseRequest: async (requestId, payload) => {
    try {
      const res = await api.post(`/barcodes/close-requests/${requestId}/respond`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/return ({barcode, reason, condition, remarks, gps:{lat,lng,address}, photos, documents, returnHandler})
  returnBarcode: async (payload) => {
    try {
      const res = await api.post('/barcodes/return', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/return-multiple ({transactionId, barcodesToReturn, returnMethod, handlerId, reason, condition, remarks, photos, coordinates:[lng,lat], documents})
  returnMultipleBarcodes: async (payload) => {
    try {
      const res = await api.post('/barcodes/return-multiple', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/barcodes/return/:returnId/accept ({remarks})
  acceptReturn: async (returnId, payload = {}) => {
    try {
      const res = await api.put(`/barcodes/return/${returnId}/accept`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/barcodes/returns/bulk-accept ({returnIds:[...], remarks, documents})
  bulkAcceptReturns: async (payload = {}) => {
    try {
      const res = await api.post('/barcodes/returns/bulk-accept', payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/barcodes/return/:returnId/assign-handler ({handlerId, remarks})
  assignReturnHandler: async (returnId, payload) => {
    try {
      const res = await api.put(`/barcodes/return/${returnId}/assign-handler`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // PUT /api/barcodes/return/:returnId/handler-action ({actionType:'collect'|'deliver'|'reject', remarks})
  returnHandlerAction: async (returnId, payload) => {
    try {
      const res = await api.put(`/barcodes/return/${returnId}/handler-action`, payload);
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // ===================== List Endpoints (History & Action Center Tabs) =====================
  getAllTransfers: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/transfers', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getAllSplits: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/splits', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getAllReturns: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/returns', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getTransfersList: function (params = {}) {
    return this.getAllTransfers(params);
  },

  getReturnsList: function (params = {}) {
    return this.getAllReturns(params);
  },

  getMaterialsTree: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/tree', { params });
      return res.data;
    } catch (err) {
      return { success: false, materials: [], data: [], message: toResult(err).message };
    }
  },

  getAllCloseRequests: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/close-requests', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getAllExchanges: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/exchange-requests', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getAllMerges: async (params = {}) => {
    try {
      const res = await api.get('/barcodes/list/merge-requests', { params });
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  // Pending queue list endpoints
  getMyApprovers: async () => {
    try {
      const res = await api.get('/store-config/my-approvers');
      return res.data;
    } catch (err) {
      try {
        const res2 = await api.get('/material/my-approvers');
        return res2.data;
      } catch (err2) {
        return { success: false, message: toResult(err2).message, data: null };
      }
    }
  },

  getPendingTransfers: async () => {
    try {
      const res = await api.get('/barcodes/pending/transfers');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingSplits: async () => {
    try {
      const res = await api.get('/barcodes/split-requests/pending');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingReturns: async () => {
    try {
      const res = await api.get('/barcodes/returns/pending');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingCloseRequests: async () => {
    try {
      const res = await api.get('/barcodes/close-requests/pending');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingExchanges: async () => {
    try {
      const res = await api.get('/barcodes/exchange-requests/pending');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getPendingMerges: async () => {
    try {
      const res = await api.get('/barcodes/merge-requests/pending');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  // ===================== Master Data =====================
  getDepartments: async () => {
    try {
      const res = await api.get('/departments');
      if (res.data && (res.data.data || Array.isArray(res.data))) {
        return res.data;
      }
    } catch (err) {
      console.warn('Departments fetch warning, using fallback list');
    }
    return {
      success: true,
      data: [
        { _id: 'dept-operations', name: 'Operations & Logistics' },
        { _id: 'dept-store', name: 'Store Warehouse' },
        { _id: 'dept-engineering', name: 'Engineering & Maintenance' },
      ],
    };
  },

  // --- Store Task Endpoints ---
  getStoreTaskByTransaction: async (txnId) => {
    try {
      const res = await api.get(`/material/store-tasks/transaction/${txnId}`);
      return res.data;
    } catch (err) {
      throw err;
    }
  },
  getStoreTaskById: async (id) => {
    try {
      const res = await api.get(`/material/store-tasks/${id}`);
      return res.data;
    } catch (err) {
      throw err;
    }
  },
  escalateStoreTask: async (payload) => {
    try {
      const res = await api.post(`/material/store-tasks/escalate`, payload);
      return res.data;
    } catch (err) {
      throw err;
    }
  },
  submitStoreTask: async (id, payload) => {
    try {
      const res = await api.post(`/material/store-tasks/${id}/submit`, payload);
      return res.data;
    } catch (err) {
      throw err;
    }
  },

  // Users & Reference Data
  getCurrentUser: async () => {
    try {
      const res = await api.get('/auth/me').catch(() => api.get('/employees/me'));
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  getUsers: async () => {
    try {
      const res = await api.get('/employees?limit=1000&allDepartments=true');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  getStoreEmployees: async () => {
    try {
      const res = await api.get('/material/store-tasks/employees');
      return res.data;
    } catch (err) {
      return { success: false, message: toResult(err).message, data: [] };
    }
  },

  // ===================== Uploads (Cloudinary-only) =====================
  // POST /api/upload/base64  { image, name, type, geoTag } -> { success, message, url, publicId }
  uploadBase64: async (base64Data, onProgress, meta = {}) => {
    try {
      const clean = String(base64Data || '').replace(/^data:[^;]+;base64,/i, '');
      const payload = {
        image: clean,
        ...(meta?.name ? { name: meta.name } : {}),
        ...(meta?.type ? { type: meta.type } : {}),
        ...(meta?.geoTag ? { geoTag: meta.geoTag } : {}),
      };
      const uploadConfig = {
        timeout: 120000,
        ...(onProgress
          ? {
              onUploadProgress: (e) => {
                if (e?.total) onProgress(Math.min(99, Math.round((e.loaded * 100) / e.total)));
              },
            }
          : {}),
      };
      try {
        const res = await api.post('/upload/base64', payload, uploadConfig);
        if (res && res.data && res.data.url) return res.data;
        return res?.data || { success: false, message: 'Cloudinary upload failed.' };
      } catch (primaryErr) {
        if (primaryErr?.response?.status === 404) {
          const res2 = await api.post('/material/upload/base64', payload, uploadConfig);
          return res2.data;
        }
        throw primaryErr;
      }
    } catch (err) {
      return toResult(err);
    }
  },

  // GET /api/material/reports/unified (strictly employee-scoped for mobile)
  getMyMaterialReport: async (params = {}) => {
    try {
      const res = await api.get('/material/reports/unified', {
        params: { ...params, scope: 'mine' },
      });
      return res.data;
    } catch (err) {
      return toResult(err);
    }
  },

  // POST /api/upload  formData -> { success, message, url, publicId }
  uploadFile: async (formData, onProgress) => {
    try {
      const uploadConfig = {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 120000,
        ...(onProgress
          ? {
              onUploadProgress: (e) => {
                if (e?.total) onProgress(Math.min(99, Math.round((e.loaded * 100) / e.total)));
              },
            }
          : {}),
      };
      try {
        const res = await api.post('/upload', formData, uploadConfig);
        if (res && res.data && res.data.url) return res.data;
        return res?.data || { success: false, message: 'Cloudinary upload failed.' };
      } catch (primaryErr) {
        if (primaryErr?.response?.status === 404) {
          const res2 = await api.post('/material/upload', formData, uploadConfig);
          return res2.data;
        }
        throw primaryErr;
      }
    } catch (err) {
      return toResult(err);
    }
  },
};

export { materialApi };
export default materialApi;
