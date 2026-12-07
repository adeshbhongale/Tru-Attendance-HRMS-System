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
router.post('/:id/approve', loan.approveLoan);
router.post('/:id/reject', loan.rejectLoan);
router.post('/:id/payment', loan.markLoanPaid);

module.exports = router;
