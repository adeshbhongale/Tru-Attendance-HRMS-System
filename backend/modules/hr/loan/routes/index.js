const express = require('express');
const router = express.Router();
const loan = require('../controllers/loan.controller');

// Employee loan submission & own applications
router.post('/', loan.submitLoanApplication);
router.get('/my', loan.myLoans);
router.get('/history', loan.loanHistory);

// In-app approvals (Department VP -> CEO -> Accounts)
router.get('/approvals', loan.myLoanApprovals);
router.get('/accounts/pending', loan.accountsPendingLoans);
router.get('/:id/sanction-letter', loan.downloadSanctionLetterPdf);
router.post('/:id/approve', loan.approveLoan);
router.post('/:id/reject', loan.rejectLoan);
router.post('/:id/payment', loan.markLoanPaid);
router.post('/:id/repay-full', loan.submitFullRepayment);
router.post('/:id/verify-full-repay', loan.verifyFullRepayment);
router.post('/:id/repay-partial', loan.submitPartialRepayment);
router.post('/:id/verify-partial-repay', loan.verifyPartialRepayment);
router.post('/:id/defer', loan.requestLoanDeferment);
router.post('/:id/decide-deferment', loan.decideLoanDeferment);
router.post('/:id/cancel-deferment', loan.cancelLoanDeferment);
router.post('/:id/mark-resigned', loan.markLoanResigned);
router.post('/:id/extend-notice-charge', loan.addExtendedNoticeCharge);
router.post('/:id/accounts-fnf-settle', loan.settleLoanFnfByAccounts);

module.exports = router;
