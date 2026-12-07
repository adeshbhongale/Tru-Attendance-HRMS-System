import api from '../../../../api/axios';

const unwrap = (res) => res?.data || { success: false, message: 'No response' };

const fail = (err, fallback) => ({
  success: false,
  status: err?.response?.status,
  message: err?.response?.data?.message || err?.message || fallback,
});

const loanApi = {
  async submitLoanApplication(payload) {
    try {
      const res = await api.post('/loans', payload);
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to submit loan application.');
    }
  },

  async getMyLoans() {
    try {
      const res = await api.get('/loans/my');
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to load loan applications.');
    }
  },

  async getLoanApprovals(status = 'PENDING') {
    try {
      const res = await api.get('/loans/approvals', { params: { status } });
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to load loan approvals.');
    }
  },

  async approveLoan(id, remark = '', amount) {
    try {
      const body = { remark };
      if (amount !== undefined && amount !== null && amount !== '') {
        body.amount = Number(amount);
      }
      const res = await api.post(`/loans/${id}/approve`, body);
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to approve loan.');
    }
  },

  async rejectLoan(id, remark) {
    try {
      const res = await api.post(`/loans/${id}/reject`, { remark });
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to reject loan.');
    }
  },

  async markLoanPaid(id, payload = {}) {
    try {
      const res = await api.post(`/loans/${id}/payment`, payload);
      return unwrap(res);
    } catch (err) {
      return fail(err, 'Failed to mark loan as paid.');
    }
  },
};

export default loanApi;
