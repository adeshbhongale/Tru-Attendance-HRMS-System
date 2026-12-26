const express = require('express');
const router = express.Router();

const master = require('../controllers/expenseMaster.controller');
const claim = require('../controllers/expenseClaim.controller');
const workflow = require('../controllers/expenseWorkflow.controller');
const upload = require('../controllers/expenseUpload.controller');
const approval = require('../controllers/expenseApproval.controller');
const petty = require('../controllers/pettyCash.controller');
const financeHead = require('../controllers/expenseFinanceHead.controller');
const { canConfigure } = require('../services/expenseAccess');

// Policy / master mutations: HR, Company Admin, Super Admin only
const requireConfigRole = (req, res, next) => (canConfigure(req.user)
  ? next()
  : res.status(403).json({ success: false, message: 'Only HR / Admin / Super Admin can change expense configuration.' }));

// Policy & master data
router.get('/policies', master.listPolicies);
router.get('/policies/active', master.getActivePolicy);
router.post('/policies', requireConfigRole, master.createPolicy);
router.put('/policies/:id', requireConfigRole, master.updatePolicy);
router.delete('/policies/:id', requireConfigRole, master.deletePolicy);
router.post('/policies/:id/publish', requireConfigRole, master.publishPolicy);

router.get('/types', master.getTypes);
router.post('/types', requireConfigRole, master.createType);
router.put('/types/:id', requireConfigRole, master.updateType);
router.delete('/types/:id', requireConfigRole, master.deleteType);
router.get('/cities', master.listCities);
router.post('/cities', requireConfigRole, master.createCity);
router.put('/cities/:id', requireConfigRole, master.updateCity);
router.delete('/cities/:id', requireConfigRole, master.deleteCity);
router.get('/cities/:city', master.resolveCity);
router.get('/entitlements', master.listEntitlements);
router.get('/entitlements/all', master.listAllEntitlements);
router.post('/entitlements', requireConfigRole, master.createEntitlement);
router.put('/entitlements/:id', requireConfigRole, master.updateEntitlement);
router.delete('/entitlements/:id', requireConfigRole, master.deleteEntitlement);
router.get('/travel-modes', master.listTravelModes);
router.get('/travel-modes/all', master.listAllTravelModes);
router.post('/travel-modes', requireConfigRole, master.createTravelMode);
router.put('/travel-modes/:id', requireConfigRole, master.updateTravelMode);
router.delete('/travel-modes/:id', requireConfigRole, master.deleteTravelMode);
router.get('/levels', master.listLevels);
router.get('/grades', master.listGrades);
router.get('/employees', master.employeeOptions);

// Mobile form configuration (types per mode, receipt / remark / full-payment limits)
router.get('/claim-config', claim.getClaimConfig);
// Outstation status, near-workplace prompt close & dismissal (Dashboard, Attendance, Claims)
router.get('/outstation-status', claim.getOutstationStatus);
router.post('/outstation-status/close', claim.closeOutstationStatus);
router.post('/outstation-status/dismiss-prompt', claim.dismissOutstationPrompt);
// Outstation conversion requests (Employee apply beyond dynamic km -> Reporting Manager / Admin Other Approvals)
router.post('/outstation-requests', claim.submitOutstationRequest);
router.get('/outstation-requests/my', claim.getMyOutstationRequests);
router.get('/outstation-requests/team', claim.getTeamOutstationRequests);
router.post('/outstation-requests/:id/approve', claim.approveOutstationRequest);
router.post('/outstation-requests/:id/reject', claim.rejectOutstationRequest);
// Admin Panel Outstation Dashboard & manual employee status override (Company Admin & Super Admin)
router.get('/outstation/dashboard', master.getOutstationDashboard);
router.put('/outstation/employees/:userId/status', master.updateEmployeeOutstationStatus);
// Super Admin claim submission switch (ON/OFF) & normal claim max past-day limit & outstation rules
router.get('/claim-control', master.getClaimControl);
router.put('/claim-control', master.updateClaimControl);
// Travel modes + subtypes with the employee's Level Entitlement for each (all modes visible to all)
router.get('/travel-config', claim.getTravelConfig);

// Proof document uploads, metadata, signed preview URLs, download & deletion
router.post('/uploads', upload.uploadMiddleware, upload.uploadProofFile);
router.post('/uploads/base64', upload.uploadProofBase64);
router.get('/uploads/view', upload.viewProofDocument);
router.get('/uploads/documents/:id', upload.getDocument);
router.get('/uploads/documents/:id/preview-url', upload.generatePreviewUrl);
router.post('/uploads/documents/:id/preview-url', upload.generatePreviewUrl);
router.get('/uploads/documents/:id/stream', upload.streamSignedDocument);
router.get('/uploads/documents/:id/download', upload.downloadDocument);
router.delete('/uploads/documents/:id', upload.deleteDocument);

// Claims
router.get('/claims', claim.listClaims);
router.get('/claims/my', claim.myClaims);
router.get('/claims/by-request/:requestId', claim.getClaimByRequestId);
router.get('/claims/:id', claim.getClaim);
router.get('/claims/:id/pdf', claim.downloadClaimPdf);
router.post('/claims/preview', claim.previewClaim);
// Lodging nights / food days + date-wise remaining shared food entitlement
router.post('/claims/food-entitlement', claim.foodEntitlement);
router.post('/claims', claim.createClaim);
router.put('/claims/:id', claim.updateClaim);
router.delete('/claims/:id', claim.deleteClaim);
router.post('/claims/:id/submit', claim.submitClaim);

// Approval stage (Full Payment -> Management, OTHER expense -> Reporting Manager), before Accounts
router.get('/approvers', approval.listApprovers);
router.get('/approvals', approval.myApprovals);
router.get('/approvals/reporting-manager-pending', approval.reportingManagerPending);
router.post('/claims/:id/approve', approval.approveClaim);
router.post('/claims/:id/approval-reject', approval.rejectApproval);

// CFO / Finance Head (2nd approval for Full Payment / Stock Purchase), one per company.
// View: HR Admin / Company Admin / Super Admin; change: Company Admin / Super Admin (checked in handler)
router.get('/finance-head', financeHead.getFinanceHead);
router.put('/finance-head', financeHead.setFinanceHead);

// Decisions: an approved / Pending claim is marked Paid or Rejected by Accounts
router.get('/accounts/pending', workflow.pendingQueue);
router.post('/claims/accounts-confirm-bulk', workflow.bulkConfirmClaims);
router.post('/claims/:id/accounts-confirm', workflow.confirmClaim);
router.post('/claims/:id/accounts-unconfirm', workflow.unconfirmClaim);
router.post('/claims/:id/accounts-approve', workflow.accountsApproveClaim);
router.post('/claims/:id/payment', workflow.markPaid);
router.post('/claims/:id/reject', workflow.rejectClaim);
router.post('/claims/:id/reopen', workflow.reopenClaim);

// Reports / audit
router.get('/reports', workflow.getExpenseReports);
router.get('/reports/summary', workflow.getExpenseReportsSummary);
router.get('/reports/filter-options', workflow.getReportFilterOptions);
router.get('/reports/export', workflow.exportExpenseReportsCSV);
router.get('/reports/export-excel', workflow.exportExpenseReportsExcel);
router.get('/audit', workflow.auditLogs);
router.get('/dashboard-analytics', workflow.getExpenseDashboardAnalytics);

// Petty cash wallet: employee (own wallet only; identity from the auth token)
router.get('/petty-cash/wallet', petty.myWallet);
router.get('/petty-cash/transactions', petty.myTransactions);
router.get('/petty-cash/advance-providers', petty.advanceProviders);
router.get('/petty-cash/requests', petty.myRequests);
router.post('/petty-cash/requests', petty.createRequest);
router.put('/petty-cash/requests/:id', petty.updateRequest);
router.delete('/petty-cash/requests/:id', petty.deleteRequest);
router.post('/petty-cash/requests/:id/accept', petty.acceptRequest);
router.get('/petty-cash/return-requests', petty.myReturnRequests);
router.post('/petty-cash/return-requests', petty.createReturnRequest);
router.put('/petty-cash/return-requests/:id', petty.updateReturnRequest);
router.delete('/petty-cash/return-requests/:id', petty.deleteReturnRequest);

// Petty cash wallet: Team Lead advance & return approvals (mobile Other Approvals)
router.get('/petty-cash/team-lead/requests', petty.teamLeadRequests);
router.post('/petty-cash/team-lead/requests/:id/submit', petty.submitTeamLeadAdvance);
router.post('/petty-cash/team-lead/requests/:id/reject', petty.rejectTeamLeadAdvance);
router.get('/petty-cash/team-lead/return-requests', petty.teamLeadReturnRequests);
router.post('/petty-cash/team-lead/return-requests/:id/approve', petty.approveTeamLeadReturnRequest);
router.post('/petty-cash/team-lead/return-requests/:id/reject', petty.rejectTeamLeadReturnRequest);

// Petty cash wallet: Accounts Admin (role checked in every handler; HR Admin read-only on GET/export)
router.get('/petty-cash/admin/summary', petty.adminSummary);
router.get('/petty-cash/admin/settings', petty.getPettyCashSettings);
router.put('/petty-cash/admin/settings', petty.updatePettyCashSettings);
router.get('/petty-cash/admin/wallets', petty.adminWallets);
router.get('/petty-cash/admin/wallets/export-excel', petty.exportDashboardExcel);
router.get('/petty-cash/admin/ledgers/export-excel', petty.exportEmployeeLedgersExcel);
router.get('/petty-cash/admin/wallets/:employeeId', petty.adminWalletDetail);
router.post('/petty-cash/admin/wallets/:employeeId/enable', petty.setEnabled);
router.post('/petty-cash/admin/wallets/:employeeId/advance-provider', petty.setAdvanceProvider);
router.post('/petty-cash/admin/wallets/:employeeId/base-limit', petty.setBaseLimit);
router.post('/petty-cash/admin/wallets/:employeeId/topup', petty.topUp);
router.post('/petty-cash/admin/wallets/:employeeId/adjust', petty.adjust);
router.get('/petty-cash/admin/transactions/:id', petty.transactionDetail);
router.post('/petty-cash/admin/transactions/:id/reverse', petty.reverse);
router.get('/petty-cash/admin/requests', petty.adminRequests);
router.post('/petty-cash/admin/requests/:id/approve', petty.approveRequest);
router.post('/petty-cash/admin/requests/:id/reject', petty.rejectRequest);
router.post('/petty-cash/admin/requests/:id/fulfil', petty.fulfilRequest);
router.get('/petty-cash/admin/return-requests', petty.adminReturnRequests);
router.get('/petty-cash/admin/return-requests/:id', petty.adminReturnRequestDetail);
router.post('/petty-cash/admin/return-requests/:id/approve', petty.approveReturnRequest);
router.post('/petty-cash/admin/return-requests/:id/reject', petty.rejectReturnRequest);
router.get('/petty-cash/admin/reports', petty.reports);
router.get('/petty-cash/admin/reports/export', petty.exportReport);

// Enhanced Petty Cash Return, Defer Approvals & Daily Penalty
router.get('/petty-cash/enhanced', petty.myEnhancedSummary);
router.get('/petty-cash/defer-requests/approvals', petty.reportingManagerDeferRequests);
router.post('/petty-cash/defer-requests/:id/approve', petty.approveDeferRequest);
router.post('/petty-cash/defer-requests/:id/reject', petty.rejectDeferRequest);
router.get('/petty-cash/admin/enhanced', petty.adminEnhancedOverview);
router.get('/petty-cash/admin/enhanced/:employeeId/history', petty.adminEmployeeEnhancedHistory);
router.post('/petty-cash/admin/enhanced/:creditId/confirm-return', petty.adminConfirmEnhancedReturn);
router.post('/petty-cash/admin/enhanced/run-penalties', petty.adminRunPenalties);

// Company Enhancement Request 2-level approvals (1. Reporting Manager -> 2. Departmental VP -> Accounts Admin)
router.get('/petty-cash/enhancement-approvals', petty.enhancementApprovals);
router.post('/petty-cash/enhancement-approvals/:id/approve', petty.approveEnhancementStep);
router.post('/petty-cash/enhancement-approvals/:id/reject', petty.rejectEnhancementStep);

module.exports = router;
