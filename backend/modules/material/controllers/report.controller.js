const Transaction = require('../models/Transaction');
const Barcode = require('../models/Barcode');


// Helper function to build transaction filter based on query parameters and user role permissions
const buildReportFilter = async (req) => {
  const { 
    startDate, 
    endDate, 
    department, 
    status, 
    documentType, 
    sender, 
    receiver, 
    handler, 
    barcode, 
    expectedReturnDate,
    flow,
    scope
  } = req.query;

  const filter = { companyId: req.tenant.companyId };

  // Status Filter
  if (status && status !== 'all' && status !== '') {
    filter.status = status;
  }

  // Document Type Filter
  if (documentType && documentType !== 'all' && documentType !== '') {
    filter.documentType = documentType;
  }

  // Date Range (Created At)
  if (startDate && endDate) {
    filter.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
  } else if (startDate) {
    filter.createdAt = { $gte: new Date(startDate) };
  } else if (endDate) {
    filter.createdAt = { $lte: new Date(endDate) };
  }

  // Expected Return Date Filter
  if (expectedReturnDate) {
    const targetDate = new Date(expectedReturnDate);
    const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
    const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));
    filter.expectedReturnDate = { $gte: startOfDay, $lte: endOfDay };
  }

  // Department Filter
  if (department && department !== 'all' && department !== '') {
    filter.department = department;
  }

  // Sender (Requester) Filter
  if (sender) {
    filter.requester = sender;
  }

  // Receiver Filter
  if (receiver) {
    if (receiver === 'other') {
      filter.receiver = null;
    } else {
      filter.receiver = receiver;
    }
  }

  // Handler Filter
  if (handler) {
    filter.handler = handler;
  }

  // Flow Filter (Sent / Received)
  if (flow === 'sent') {
    filter.requester = req.user._id;
  } else if (flow === 'received') {
    filter.receiver = req.user._id;
  }

  // Scope (Internal / External)
  if (scope === 'internal') {
    filter.receiver = { $ne: null };
  } else if (scope === 'external') {
    filter.receiver = null;
  }

  // Barcode Search
  if (barcode && barcode.trim()) {
    filter['materials.barcodes.barcode'] = { $regex: barcode.trim(), $options: 'i' };
  }

  // Role-based visibility checks
  if (req.user.role === 'employee') {
    const userBarcodes = await Barcode.find({ owner: req.user._id, companyId: req.tenant.companyId });
    const txnIds = userBarcodes.map(b => b.transactionId);

    // Find all return requests (even completed/delivered ones) where the user was the return handler
    const ReturnModel = require('../models/Return');
    const returnDocs = await ReturnModel.find({ returnHandler: req.user._id, companyId: req.tenant.companyId });
    const returnTxnIds = returnDocs.map(r => r.transactionId);

    // Employees can only see transactions they are part of (requester, receiver, handler) or own barcodes for
    const userConditions = [
      { requester: req.user._id },
      { receiver: req.user._id },
      { handler: req.user._id },
      { transactionId: { $in: [...txnIds, ...returnTxnIds] } }
    ];

    if (filter.$or) {
      filter.$and = [
        { $or: filter.$or },
        { $or: userConditions }
      ];
      delete filter.$or;
    } else {
      filter.$or = userConditions;
    }
  } else if (req.user.role === 'team_lead') {
    // Team lead only sees department's transactions
    filter.department = req.user.department._id || req.user.department;
  } else if (req.user.role === 'department_admin') {
    if (req.user.departmentAdminType === 'store' || req.user.departmentAdminType === 'management' || req.user.departmentAdminType === 'accounts') {
      // Global department admins can view all transactions
    } else {
      // Other department admins see their own department
      filter.department = req.user.department._id || req.user.department;
    }
  }

  if (req.user.role !== 'super_admin') {
    const orConditions = [
      { status: { $ne: 'rejected' } },
      { requester: req.user._id },
      { teamLead: req.user._id },
      { managementApprover: req.user._id },
      { handler: req.user._id },
      { store: req.user._id }
    ];
    if (req.user.role === 'department_admin' && req.user.departmentAdminType === 'store') {
      orConditions.push({ status: 'rejected' });
    }
    const rejectedVisibility = { $or: orConditions };
    if (filter.$and) {
      filter.$and.push(rejectedVisibility);
    } else {
      filter.$and = [rejectedVisibility];
    }
  }

  return filter;
};

exports.getTransactionReport = async (req, res) => {
  try {
    const { reportType = 'transaction' } = req.query;
    if (reportType === 'exchange') {
      const ExchangeRequest = require('../models/ExchangeRequest');
      const { barcode: bcQuery, startDate, endDate, sender, documentType } = req.query;

      const exchangeFilter = { status: 'approved', companyId: req.tenant.companyId };

      if (documentType && documentType !== 'all' && documentType !== '') {
        exchangeFilter.newDocumentType = documentType;
      }

      if (bcQuery && bcQuery.trim()) {
        const queryUpper = bcQuery.trim().toUpperCase();
        exchangeFilter.$or = [
          { oldBarcode: { $regex: queryUpper, $options: 'i' } },
          { newBarcode: { $regex: queryUpper, $options: 'i' } }
        ];
      }

      if (sender) {
        exchangeFilter.requester = sender;
      }

      if (startDate && endDate) {
        exchangeFilter.approvedAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      if (req.user.role === 'employee') {
        exchangeFilter.requester = req.user._id;
      } else if (req.user.role === 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        exchangeFilter.requester = { $in: deptUserIds };
      } else if (req.user.role === 'department_admin') {
        if (req.user.departmentAdminType !== 'store' && req.user.departmentAdminType !== 'management' && req.user.departmentAdminType !== 'accounts') {
          const User = require('../../../models/User');
          const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
          const deptUserIds = deptUsers.map(u => u._id);
          exchangeFilter.requester = { $in: deptUserIds };
        }
      }

      const exchangesRaw = await ExchangeRequest.find(exchangeFilter)
        .populate('requester', 'fullName employeeId department')
        .populate('approvedBy', 'fullName employeeId')
        .sort({ approvedAt: -1 });

      const Transaction = require('../models/Transaction');
      const exchanges = await Promise.all(exchangesRaw.map(async (ex) => {
        const txnObj = await Transaction.findOne({ transactionId: ex.transactionId, companyId: req.tenant.companyId }).select('_id').lean();
        const obj = ex.toObject();
        obj.transactionDbId = txnObj ? txnObj._id : null;
        return obj;
      }));

      return res.json({
        data: exchanges,
        report: exchanges,
        summary: {
          totalTransactions: exchanges.length,
          totalValue: exchanges.filter(e => e.newDocumentType === 'Invoice').length,
          avgValue: exchanges.filter(e => e.newDocumentType !== 'Invoice').length
        },
        total: exchanges.length
      });
    }

    if (reportType === 'conversions') {
      const CloseRequest = require('../models/CloseRequest');
      const Barcode = require('../models/Barcode');
      const { barcode: bcQuery, startDate, endDate, sender, documentType, department } = req.query;
      
      const convFilter = { status: 'approved', companyId: req.tenant.companyId };

      if (documentType && documentType !== 'all' && documentType !== '') {
        convFilter.documentType = documentType;
      } else {
        convFilter.documentType = { $in: ['DC Internal', 'DC FOC', 'Invoice'] };
      }

      if (bcQuery && bcQuery.trim()) {
        convFilter.barcode = { $regex: bcQuery.trim().toUpperCase(), $options: 'i' };
      }

      if (sender) {
        convFilter.requester = sender;
      }

      if (startDate && endDate) {
        convFilter.approvedAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      if (req.user.role === 'employee') {
        convFilter.requester = req.user._id;
      } else if (req.user.role === 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        convFilter.requester = { $in: deptUserIds };
      } else if (req.user.role === 'department_admin') {
        if (req.user.departmentAdminType !== 'store' && req.user.departmentAdminType !== 'management' && req.user.departmentAdminType !== 'accounts') {
          const User = require('../../../models/User');
          const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
          const deptUserIds = deptUsers.map(u => u._id);
          convFilter.requester = { $in: deptUserIds };
        }
      }

      if (department && department !== 'all' && department !== '' && req.user.role !== 'employee' && req.user.role !== 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        convFilter.requester = { $in: deptUserIds };
      }

      const conversions = await CloseRequest.find(convFilter)
        .populate('requester', 'fullName employeeId department')
        .populate('approvedBy', 'fullName employeeId')
        .sort({ approvedAt: -1 });

      const repRole = String(req.user?.role || '').toLowerCase().trim();
      const repRoleNorm = repRole.replace(/[-_ ]/g, '');
      const repRoleCode = String(req.user?.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
      const repAdminType = String(req.user?.departmentAdminType || req.user?.adminType || '').toLowerCase().trim();
      const repDesig = String(req.user?.designation || '').toLowerCase().trim();
      const repIsExec =
        !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(repRoleCode) && (
          /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(repRoleCode) ||
          (Number.isFinite(Number(req.user?.roleLevel)) && Number(req.user?.roleLevel) >= 1) ||
          repDesig === 'management'
        );
      let allowRepInvoice =
        req.user?.isSuperAdmin === true ||
        req.user?.scope === 'GLOBAL' ||
        ['super_admin', 'superadmin', 'company_admin', 'companyadmin', 'store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1', 'accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(repRole) ||
        ['superadmin', 'companyadmin', 'storeadmin', 'storemanager', 'storeteamlead', 'accountadmin', 'accountsadmin'].includes(repRoleNorm) ||
        ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'STORE_ADMIN', 'TCSTR1', 'TCST7A', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(repRoleCode) ||
        (repRole === 'admin' && !repIsExec) ||
        (repRole === 'department_admin' && ['store', 'warehouse', 'accounts', 'account', 'finance'].includes(repAdminType));
      if (!allowRepInvoice && req.tenant?.companyId) {
        try {
          const StoreConfiguration = require('../../../models/StoreConfiguration');
          const sc = await StoreConfiguration.findOne({ companyId: req.tenant.companyId }).select('teamLead').lean();
          if (sc?.teamLead && String(sc.teamLead) === String(req.user._id)) allowRepInvoice = true;
        } catch (_) { }
      }

      const enrichedConversions = [];
      for (const conv of conversions) {
        const bc = await Barcode.findOne({ barcode: conv.barcode, companyId: req.tenant.companyId });
        const convObj = conv.toObject();
        if (!allowRepInvoice) {
          delete convObj.invoiceNumber;
          delete convObj.invoiceUrl;
          delete convObj.invoiceFiles;
        }
        enrichedConversions.push({
          ...convObj,
          materialName: bc ? bc.materialName : 'N/A'
        });
      }

      return res.json({
        data: enrichedConversions,
        report: enrichedConversions,
        summary: {
          totalTransactions: enrichedConversions.length,
          totalValue: enrichedConversions.filter(c => c.documentType === 'Invoice').length,
          avgValue: enrichedConversions.filter(c => c.documentType !== 'Invoice').length
        },
        total: enrichedConversions.length
      });
    }

    if (reportType === 'returns') {
      const Return = require('../models/Return');
      const { status, barcode, startDate, endDate, handler } = req.query;
      const returnFilter = { companyId: req.tenant.companyId };

      if (status && status !== 'all' && status !== '') {
        returnFilter.status = status;
      }
      if (barcode && barcode.trim()) {
        returnFilter.barcode = { $regex: barcode.trim().toUpperCase(), $options: 'i' };
      }
      if (handler) {
        returnFilter.returnHandler = handler;
      }
      if (startDate && endDate) {
        returnFilter.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      const returns = await Return.find(returnFilter)
        .populate('fromUser', 'fullName employeeId')
        .populate('returnHandler', 'fullName employeeId')
        .sort({ createdAt: -1 });

      return res.json({
        data: returns,
        report: returns,
        summary: {
          totalTransactions: returns.length,
          totalValue: returns.filter(r => r.condition === 'good').length,
          avgValue: returns.filter(r => r.condition !== 'good').length
        },
        total: returns.length
      });
    }

    if (reportType === 'handler') {
      const { handler } = req.query;
      const filter = await buildReportFilter(req);

      delete filter.$or;
      delete filter.$and;

      const targetHandlerId = req.user.role === 'employee' ? req.user._id : handler;
      const isGlobalAdmin = req.user.role === 'super_admin' || 
                           (req.user.role === 'department_admin' && 
                            ['store', 'management', 'accounts'].includes(req.user.departmentAdminType));

      if (targetHandlerId) {
        if (!isGlobalAdmin && targetHandlerId.toString() !== req.user._id.toString()) {
          // Keep department filter
          filter.department = req.user.department?._id || req.user.department;
        } else {
          delete filter.department;
        }
        const ReturnModel = require('../models/Return');
        const returnDocs = await ReturnModel.find({ returnHandler: targetHandlerId, companyId: req.tenant.companyId });
        const returnTxnIds = returnDocs.map(r => r.transactionId);

        filter.$or = [
          { handler: targetHandlerId },
          { 'pendingHandlerTransfer.toHandler': targetHandlerId },
          { 'pendingHandlerTransfer.fromHandler': targetHandlerId },
          { transactionId: { $in: returnTxnIds } },
          { 'timeline': { 
              $elemMatch: { 
                $or: [
                  { 'metadata.handlerId': targetHandlerId },
                  { 'metadata.toHandlerId': targetHandlerId },
                  { 'metadata.fromHandlerId': targetHandlerId },
                  { 'metadata.fromHandler': targetHandlerId },
                  { 'metadata.toHandler': targetHandlerId },
                  { user: targetHandlerId, action: { $in: ['Handler Assigned', 'Handler Accepted', 'Handler Transfer Accepted', 'Handler Picked Up', 'Handler Delivered', 'Return Handler Reassigned'] } }
                ] 
              } 
            } 
          }
        ];
      } else {
        filter.handler = { $ne: null };
        if (!isGlobalAdmin) {
          filter.$or = [
            { department: req.user.department?._id || req.user.department },
            { handler: req.user._id }
          ];
          delete filter.department;
        }
      }

      const transactions = await Transaction.find(filter)
        .populate('requester', 'fullName employeeId')
        .populate('receiver', 'fullName employeeId department')
        .populate('handler', 'fullName employeeId')
        .populate('department', 'name')
        .sort({ createdAt: -1 });

      return res.json({
        data: transactions,
        report: transactions,
        summary: {
          totalTransactions: transactions.length,
          totalValue: transactions.filter(t => ['active', 'completed', 'closed'].includes(t.status)).length,
          avgValue: transactions.filter(t => !['active', 'completed', 'closed', 'rejected'].includes(t.status)).length
        },
        total: transactions.length
      });
    }

    // Default: Transaction Report
    const filter = await buildReportFilter(req);
    const transactions = await Transaction.find(filter)
      .populate('requester', 'fullName employeeId')
      .populate('receiver', 'fullName employeeId department')
      .populate('handler', 'fullName employeeId')
      .populate('department', 'name')
      .sort({ createdAt: -1 });

    const totalTransactions = transactions.length;
    const totalValue = transactions.reduce((sum, t) => sum + (t.grandTotal || 0), 0);
    const avgValue = totalTransactions > 0 ? totalValue / totalTransactions : 0;

    res.json({
      data: transactions,
      report: transactions,
      summary: {
        totalTransactions,
        totalValue,
        avgValue
      },
      total: totalTransactions
    });
  } catch (error) {
    console.error('Error generating report:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.exportTransactionReport = async (req, res) => {
  try {
    const { reportType = 'transaction' } = req.query;
    const ExcelJS = require('exceljs'); // lazy: keep out of RAM until an export runs
    const workbook = new ExcelJS.Workbook();

    if (reportType === 'exchange') {
      const ExchangeRequest = require('../models/ExchangeRequest');
      const { barcode: bcQuery, startDate, endDate, sender, documentType } = req.query;

      const exchangeFilter = { status: 'approved', companyId: req.tenant.companyId };

      if (documentType && documentType !== 'all' && documentType !== '') {
        exchangeFilter.newDocumentType = documentType;
      }

      if (bcQuery && bcQuery.trim()) {
        const queryUpper = bcQuery.trim().toUpperCase();
        exchangeFilter.$or = [
          { oldBarcode: { $regex: queryUpper, $options: 'i' } },
          { newBarcode: { $regex: queryUpper, $options: 'i' } }
        ];
      }

      if (sender) {
        exchangeFilter.requester = sender;
      }

      if (startDate && endDate) {
        exchangeFilter.approvedAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      if (req.user.role === 'employee') {
        exchangeFilter.requester = req.user._id;
      } else if (req.user.role === 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        exchangeFilter.requester = { $in: deptUserIds };
      } else if (req.user.role === 'department_admin') {
        if (req.user.departmentAdminType !== 'store' && req.user.departmentAdminType !== 'management' && req.user.departmentAdminType !== 'accounts') {
          const User = require('../../../models/User');
          const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
          const deptUserIds = deptUsers.map(u => u._id);
          exchangeFilter.requester = { $in: deptUserIds };
        }
      }

      const exchanges = await ExchangeRequest.find(exchangeFilter)
        .populate('requester', 'fullName employeeId department')
        .populate('approvedBy', 'fullName employeeId')
        .sort({ approvedAt: -1 });

      const sheet = workbook.addWorksheet('Barcode Exchanges');
      sheet.columns = [
        { header: 'Transaction ID', key: 'transactionId', width: 20 },
        { header: 'Old Barcode', key: 'oldBarcode', width: 15 },
        { header: 'New Barcode', key: 'newBarcode', width: 15 },
        { header: 'Material Name', key: 'materialName', width: 25 },
        { header: 'New Doc Type', key: 'newDocumentType', width: 15 },
        { header: 'Requester Name', key: 'requesterName', width: 25 },
        { header: 'Employee ID', key: 'employeeId', width: 15 },
        { header: 'Warranty Reason', key: 'warrantyReason', width: 35 },
        { header: 'Approved By', key: 'approvedBy', width: 25 },
        { header: 'Approved Date', key: 'approvedDate', width: 20 }
      ];

      for (const e of exchanges) {
        const approvedDateStr = (e.approvedAt && typeof e.approvedAt.toLocaleDateString === 'function') ? e.approvedAt.toLocaleDateString('en-IN') : 'N/A';
        sheet.addRow({
          transactionId: e.transactionId,
          oldBarcode: e.oldBarcode,
          newBarcode: e.newBarcode || 'Pending',
          materialName: e.materialName,
          newDocumentType: e.newDocumentType,
          requesterName: e.requester?.fullName || 'N/A',
          employeeId: e.requester?.employeeId || 'N/A',
          warrantyReason: e.warrantyReason || '',
          approvedBy: e.approvedBy?.fullName || 'N/A',
          approvedDate: approvedDateStr
        });
      }
      sheet.getRow(1).font = { bold: true };
    } else if (reportType === 'conversions') {
      const CloseRequest = require('../models/CloseRequest');
      const Barcode = require('../models/Barcode');
      const { barcode: bcQuery, startDate, endDate, sender, documentType, department } = req.query;
      
      const convFilter = { status: 'approved', companyId: req.tenant.companyId };

      if (documentType && documentType !== 'all' && documentType !== '') {
        convFilter.documentType = documentType;
      } else {
        convFilter.documentType = { $in: ['DC Internal', 'DC FOC', 'Invoice'] };
      }

      if (bcQuery && bcQuery.trim()) {
        convFilter.barcode = { $regex: bcQuery.trim().toUpperCase(), $options: 'i' };
      }

      if (sender) {
        convFilter.requester = sender;
      }

      if (startDate && endDate) {
        convFilter.approvedAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      if (req.user.role === 'employee') {
        convFilter.requester = req.user._id;
      } else if (req.user.role === 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        convFilter.requester = { $in: deptUserIds };
      } else if (req.user.role === 'department_admin') {
        if (req.user.departmentAdminType !== 'store' && req.user.departmentAdminType !== 'management' && req.user.departmentAdminType !== 'accounts') {
          const User = require('../../../models/User');
          const deptUsers = await User.find({ department: req.user.department, companyId: req.tenant.companyId }).select('_id');
          const deptUserIds = deptUsers.map(u => u._id);
          convFilter.requester = { $in: deptUserIds };
        }
      }

      if (department && department !== 'all' && department !== '' && req.user.role !== 'employee' && req.user.role !== 'team_lead') {
        const User = require('../../../models/User');
        const deptUsers = await User.find({ department, companyId: req.tenant.companyId }).select('_id');
        const deptUserIds = deptUsers.map(u => u._id);
        convFilter.requester = { $in: deptUserIds };
      }

      const conversions = await CloseRequest.find(convFilter)
        .populate('requester', 'fullName employeeId department')
        .populate('approvedBy', 'fullName employeeId')
        .sort({ approvedAt: -1 });

      const sheet = workbook.addWorksheet('DC & Invoice Conversions');
      sheet.columns = [
        { header: 'Transaction ID', key: 'transactionId', width: 20 },
        { header: 'Barcode', key: 'barcode', width: 15 },
        { header: 'Material Name', key: 'materialName', width: 25 },
        { header: 'Document Type', key: 'documentType', width: 15 },
        { header: 'Document Number', key: 'documentNumber', width: 18 },
        { header: 'Remarks', key: 'remarks', width: 30 },
        { header: 'Requester Name', key: 'requesterName', width: 25 },
        { header: 'Employee ID', key: 'employeeId', width: 15 },
        { header: 'Approved/Closed By', key: 'approvedBy', width: 25 },
        { header: 'Closed Date', key: 'closedDate', width: 20 }
      ];

      for (const c of conversions) {
        const bc = await Barcode.findOne({ barcode: c.barcode, companyId: req.tenant.companyId });
        const closedDateStr = (c.approvedAt && typeof c.approvedAt.toLocaleDateString === 'function') ? c.approvedAt.toLocaleDateString('en-IN') : 'N/A';
        sheet.addRow({
          transactionId: c.transactionId,
          barcode: c.barcode,
          materialName: bc ? bc.materialName : 'N/A',
          documentType: c.documentType,
          documentNumber: c.documentNumber,
          remarks: c.remarks || '',
          requesterName: c.requester?.fullName || 'N/A',
          employeeId: c.requester?.employeeId || 'N/A',
          approvedBy: c.approvedBy?.fullName || 'N/A',
          closedDate: closedDateStr
        });
      }
      sheet.getRow(1).font = { bold: true };
    } else if (reportType === 'returns') {
      const Return = require('../models/Return');
      const { status, barcode, startDate, endDate, handler } = req.query;
      const returnFilter = { companyId: req.tenant.companyId };

      if (status && status !== 'all' && status !== '') {
        returnFilter.status = status;
      }
      if (barcode && barcode.trim()) {
        returnFilter.barcode = { $regex: barcode.trim().toUpperCase(), $options: 'i' };
      }
      if (handler) {
        returnFilter.returnHandler = handler;
      }
      if (startDate && endDate) {
        returnFilter.createdAt = { $gte: new Date(startDate), $lte: new Date(endDate) };
      }

      const returns = await Return.find(returnFilter)
        .populate('fromUser', 'fullName employeeId')
        .populate('returnHandler', 'fullName employeeId')
        .sort({ createdAt: -1 });

      const sheet = workbook.addWorksheet('Returns');
      sheet.columns = [
        { header: 'Transaction ID', key: 'transactionId', width: 20 },
        { header: 'Barcode', key: 'barcode', width: 15 },
        { header: 'Returned By', key: 'fromUser', width: 25 },
        { header: 'Return Handler', key: 'returnHandler', width: 25 },
        { header: 'Condition', key: 'condition', width: 15 },
        { header: 'Status', key: 'status', width: 15 },
        { header: 'Reason', key: 'reason', width: 30 },
        { header: 'Remarks', key: 'remarks', width: 30 },
        { header: 'Created Date', key: 'createdAt', width: 20 }
      ];

      returns.forEach(r => {
        const createdAtStr = (r.createdAt && typeof r.createdAt.toLocaleDateString === 'function') ? r.createdAt.toLocaleDateString('en-IN') : 'N/A';
        sheet.addRow({
          transactionId: r.transactionId,
          barcode: r.barcode,
          fromUser: r.fromUser?.fullName || 'N/A',
          returnHandler: r.returnHandler?.fullName || 'N/A',
          condition: r.condition,
          status: r.status,
          reason: r.reason,
          remarks: r.remarks,
          createdAt: createdAtStr
        });
      });
      sheet.getRow(1).font = { bold: true };
    } else if (reportType === 'handler') {
      const { handler } = req.query;
      const sheet = workbook.addWorksheet('Handler Sourcing');
      sheet.columns = [
        { header: 'Transaction ID', key: 'transactionId', width: 20 },
        { header: 'Handler Name', key: 'handler', width: 25 },
        { header: 'Requester', key: 'requester', width: 25 },
        { header: 'Receiver', key: 'receiver', width: 25 },
        { header: 'Status', key: 'status', width: 15 },
        { header: 'Grand Total', key: 'grandTotal', width: 15 },
        { header: 'Created Date', key: 'createdAt', width: 20 }
      ];
      sheet.getRow(1).font = { bold: true };

      const filter = await buildReportFilter(req);

      delete filter.$or;
      delete filter.$and;

      const targetHandlerId = req.user.role === 'employee' ? req.user._id : handler;
      const isGlobalAdmin = req.user.role === 'super_admin' || 
                           (req.user.role === 'department_admin' && 
                            ['store', 'management', 'accounts'].includes(req.user.departmentAdminType));

      if (targetHandlerId) {
        if (!isGlobalAdmin && targetHandlerId.toString() !== req.user._id.toString()) {
          // Keep department filter
          filter.department = req.user.department?._id || req.user.department;
        } else {
          delete filter.department;
        }
        const ReturnModel = require('../models/Return');
        const returnDocs = await ReturnModel.find({ returnHandler: targetHandlerId, companyId: req.tenant.companyId });
        const returnTxnIds = returnDocs.map(r => r.transactionId);

        filter.$or = [
          { handler: targetHandlerId },
          { 'pendingHandlerTransfer.toHandler': targetHandlerId },
          { 'pendingHandlerTransfer.fromHandler': targetHandlerId },
          { transactionId: { $in: returnTxnIds } },
          { 'timeline': { 
              $elemMatch: { 
                $or: [
                  { 'metadata.handlerId': targetHandlerId },
                  { 'metadata.toHandlerId': targetHandlerId },
                  { 'metadata.fromHandlerId': targetHandlerId },
                  { 'metadata.fromHandler': targetHandlerId },
                  { 'metadata.toHandler': targetHandlerId },
                  { user: targetHandlerId, action: { $in: ['Handler Assigned', 'Handler Accepted', 'Handler Transfer Accepted', 'Handler Picked Up', 'Handler Delivered', 'Return Handler Reassigned'] } }
                ] 
              } 
            } 
          }
        ];
      } else {
        filter.handler = { $ne: null };
        if (!isGlobalAdmin) {
          filter.$or = [
            { department: req.user.department?._id || req.user.department },
            { handler: req.user._id }
          ];
          delete filter.department;
        }
      }

      const transactions = await Transaction.find(filter)
        .populate('requester', 'fullName employeeId')
        .populate('receiver', 'fullName employeeId department')
        .populate('handler', 'fullName employeeId')
        .populate('department', 'name')
        .sort({ createdAt: -1 });

      transactions.forEach(t => {
        const createdAtStr = (t.createdAt && typeof t.createdAt.toLocaleDateString === 'function') ? t.createdAt.toLocaleDateString('en-IN') : 'N/A';
        sheet.addRow({
          transactionId: t.transactionId,
          handler: t.handler?.fullName || 'N/A',
          requester: t.requester?.fullName || 'N/A',
          receiver: t.receiver?.fullName || t.otherReceiverName || 'N/A',
          status: t.status,
          grandTotal: t.grandTotal || 0,
          createdAt: createdAtStr
        });
      });
    } else {
      // Default: Transaction Report
      const filter = await buildReportFilter(req);
      const transactions = await Transaction.find(filter)
        .populate('requester', 'fullName employeeId')
        .populate('receiver', 'fullName employeeId department')
        .populate('handler', 'fullName employeeId')
        .populate('department', 'name');

      const sheet = workbook.addWorksheet('Transactions');
      sheet.columns = [
        { header: 'Transaction ID', key: 'transactionId', width: 20 },
        { header: 'Requester', key: 'requester', width: 25 },
        { header: 'Date', key: 'date', width: 15 },
        { header: 'Expected Return Date', key: 'expectedReturnDate', width: 22 },
        { header: 'Status', key: 'status', width: 18 }
      ];

      transactions.forEach(t => {
        const dateStr = (t.createdAt && typeof t.createdAt.toLocaleDateString === 'function') ? t.createdAt.toLocaleDateString('en-IN') : 'N/A';
        const expectedReturnDateStr = (t.dueDate && typeof t.dueDate.toLocaleDateString === 'function') ? t.dueDate.toLocaleDateString('en-IN') : 'N/A';

        sheet.addRow({
          transactionId: t.transactionId,
          requester: t.requester?.fullName || 'N/A',
          date: dateStr,
          expectedReturnDate: expectedReturnDateStr,
          status: t.status ? t.status.replace('_', ' ').toUpperCase() : 'N/A'
        });
      });
      sheet.getRow(1).font = { bold: true };
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=IMS_Report_${reportType}.xlsx`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

exports.exportDcEmployeeReport = async (req, res) => {
  try {
    const { employeeId } = req.query;
    if (!employeeId) {
      return res.status(400).json({ message: 'Employee ID is required.' });
    }

    const CloseRequest = require('../models/CloseRequest');
    const Barcode = require('../models/Barcode');

    // Find all approved CloseRequests for this employee that are 'DC Internal' or 'DC FOC'
    const closeRequests = await CloseRequest.find({
      companyId: req.tenant.companyId,
      requester: employeeId,
      status: 'approved',
      documentType: { $in: ['DC Internal', 'DC FOC'] }
    }).populate('requester').populate('approvedBy');

    const ExcelJS = require('exceljs'); // lazy: keep out of RAM until an export runs
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('DC Report');

    sheet.columns = [
      { header: 'Transaction ID', key: 'transactionId', width: 20 },
      { header: 'Barcode', key: 'barcode', width: 15 },
      { header: 'Material Name', key: 'materialName', width: 25 },
      { header: 'Document Type', key: 'documentType', width: 15 },
      { header: 'Document Number', key: 'documentNumber', width: 18 },
      { header: 'Remarks', key: 'remarks', width: 30 },
      { header: 'Requester Name', key: 'requesterName', width: 25 },
      { header: 'Employee ID', key: 'employeeId', width: 15 },
      { header: 'Approved By', key: 'approvedBy', width: 25 },
      { header: 'Closed Date', key: 'closedDate', width: 20 }
    ];

    for (const reqObj of closeRequests) {
      const bc = await Barcode.findOne({ barcode: reqObj.barcode, companyId: req.tenant.companyId });
      const closedDateStr = (reqObj.approvedAt && typeof reqObj.approvedAt.toLocaleDateString === 'function') ? reqObj.approvedAt.toLocaleDateString('en-IN') : 'N/A';
      sheet.addRow({
        transactionId: reqObj.transactionId,
        barcode: reqObj.barcode,
        materialName: bc ? bc.materialName : 'N/A',
        documentType: reqObj.documentType,
        documentNumber: reqObj.documentNumber,
        remarks: reqObj.remarks || '',
        requesterName: reqObj.requester?.fullName || 'N/A',
        employeeId: reqObj.requester?.employeeId || 'N/A',
        approvedBy: reqObj.approvedBy?.fullName || 'N/A',
        closedDate: closedDateStr
      });
    }

    sheet.getRow(1).font = { bold: true };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=IMS_DC_Report_${employeeId}.xlsx`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export DC employee report error:', error);
    res.status(500).json({ message: 'Server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// UNIFIED MATERIAL MOVEMENT REPORTS (Admin Company-Wide + Mobile Employee-Only)
// Supports: Whole RDC Only, All Transactions with DC/Invoice, Employee Summary
// Exports: Styled Excel (.xlsx via ExcelJS) & Styled PDF (.pdf via PDFKit)
// ─────────────────────────────────────────────────────────────────────────────

const formatReportDate = (d) => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch (_) {
    return '—';
  }
};

const formatReportDateTime = (d) => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch (_) {
    return '—';
  }
};

const humanizeStatus = (val) => {
  if (!val) return '—';
  return String(val)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const getUserIdString = (u) => {
  if (!u) return '';
  if (typeof u === 'object') return String(u._id || u.id || '');
  return String(u);
};

const getUserDisplayName = (u) => {
  if (!u) return '—';
  if (typeof u === 'object') return String(u.fullName || u.name || 'Unnamed').trim();
  return '—';
};

const getUserEmpCode = (u) => {
  if (!u || typeof u !== 'object') return '';
  return String(u.employeeIdCode || u.employeeId || '').trim();
};

const resolveReportAccess = async (req, companyId) => {
  const user = req.user || {};
  const role = String(user.role || '').toLowerCase().trim();
  const roleNorm = role.replace(/[-_ ]/g, '');
  const roleCode = String(user.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
  const adminType = String(user.departmentAdminType || user.adminType || '').toLowerCase().trim();
  const desig = String(user.designation || '').toLowerCase().trim();

  const isExecRole =
    !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(roleCode) && (
      /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(roleCode) ||
      (Number.isFinite(Number(user.roleLevel)) && Number(user.roleLevel) >= 1) ||
      desig === 'management'
    );

  let isStoreConfigTL = false;
  if (companyId && user._id) {
    try {
      const StoreConfiguration = require('../../../models/StoreConfiguration');
      const sc = await StoreConfiguration.findOne({ companyId }).select('teamLead').lean();
      if (sc?.teamLead && String(sc.teamLead) === String(user._id)) {
        isStoreConfigTL = true;
      }
    } catch (_) {}
  }

  const isSuperOrCompanyAdmin =
    user.isSuperAdmin === true ||
    user.scope === 'GLOBAL' ||
    ['super_admin', 'superadmin', 'company_admin', 'companyadmin'].includes(role) ||
    ['superadmin', 'companyadmin'].includes(roleNorm) ||
    ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN'].includes(roleCode) ||
    (role === 'admin' && !isExecRole);

  const isStoreAdmin =
    isStoreConfigTL ||
    ['store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1'].includes(role) ||
    ['storeadmin', 'storemanager', 'storeteamlead'].includes(roleNorm) ||
    ['STORE_ADMIN', 'TCSTR1', 'TCST7A'].includes(roleCode) ||
    (role === 'department_admin' && ['store', 'warehouse'].includes(adminType));

  const isAccountsAdmin =
    ['accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(role) ||
    ['accountadmin', 'accountsadmin'].includes(roleNorm) ||
    ['ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode) ||
    (role === 'department_admin' && ['accounts', 'account', 'finance'].includes(adminType));

  const isManagement =
    role === 'management' ||
    (role === 'admin' && isExecRole) ||
    (role === 'department_admin' && adminType === 'management');

  const canViewAll = isSuperOrCompanyAdmin || isStoreAdmin || isAccountsAdmin || isManagement;
  const canViewInvoice = isSuperOrCompanyAdmin || isStoreAdmin || isAccountsAdmin;

  return { canViewAll, canViewInvoice };
};

const parseDateBoundary = (dateStr, isEnd = false) => {
  if (!dateStr) return null;
  const raw = String(dateStr).trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const dt = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      isEnd ? 23 : 0,
      isEnd ? 59 : 0,
      isEnd ? 59 : 0,
      isEnd ? 999 : 0
    );
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return null;
  if (isEnd) dt.setHours(23, 59, 59, 999);
  else dt.setHours(0, 0, 0, 0);
  return dt;
};

const matchStatusFilter = (rawStatus, filterVal) => {
  if (!filterVal || filterVal === 'all' || filterVal === 'ALL') return true;
  const s = String(rawStatus || '').toLowerCase().trim();
  const f = String(filterVal || '').toLowerCase().trim();
  if (f === 'pending' || f === 'pending_approval') {
    return ['draft', 'submitted', 'tl_approved', 'mgt_approved', 'store_accepted', 'ready_for_dispatch', 'ready_for_dispatch_checklist'].includes(s);
  }
  if (f === 'in_transit') {
    return ['dispatched', 'handler_assigned'].includes(s);
  }
  if (f === 'completed' || f === 'closed') {
    return ['closed', 'completed'].includes(s);
  }
  if (f === 'rejected') {
    return ['rejected', 'cancelled'].includes(s);
  }
  if (f === 'active_open') {
    return ['active', 'partially_returned', 'ready_for_return_checklist'].includes(s);
  }
  return s === f;
};

const buildUnifiedReportData = async (req) => {
  const mongoose = require('mongoose');
  const CloseRequest = require('../models/CloseRequest');
  const Return = require('../models/Return');
  const Department = require('../../../models/Department');
  const User = require('../../../models/User');
  const Company = require('../../../models/Company');
  const StoreConfiguration = require('../../../models/StoreConfiguration');

  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  const companyFilter = companyId
    ? { $or: [{ companyId }, { company: companyId }] }
    : {};

  const { canViewAll, canViewInvoice } = await resolveReportAccess(req, companyId);
  const requestedScope = String(req.query.scope || '').toLowerCase().trim();
  const effectiveScope = requestedScope === 'mine' || !canViewAll ? 'mine' : 'all';
  const currentUserId = String(req.user?._id || '');

  const modeRaw = String(req.query.mode || 'rdc_only').toLowerCase().trim();
  const mode = ['rdc_only', 'with_dc_invoice', 'employee_summary'].includes(modeRaw)
    ? (effectiveScope === 'mine' && modeRaw === 'employee_summary' ? 'rdc_only' : modeRaw)
    : 'rdc_only';

  const startDate = parseDateBoundary(req.query.startDate, false);
  const endDate = parseDateBoundary(req.query.endDate, true);
  const employeeIdFilter = effectiveScope === 'all' ? String(req.query.employeeId || '').trim() : '';
  const departmentFilter = effectiveScope === 'all' ? String(req.query.department || '').trim() : '';
  const statusFilter = String(req.query.status || '').trim();
  const barcodeStatusFilter = String(req.query.barcodeStatus || '').trim();
  const documentTypeFilter = String(req.query.documentType || '').trim();
  const customerFilter = String(req.query.customer || '').trim().toLowerCase();
  const printerTypeFilter = String(req.query.printerType || '').trim().toLowerCase();
  const searchFilter = String(req.query.search || '').trim().toLowerCase();
  const includeOptions = String(req.query.includeOptions || '') === 'true';

  // Build base DB filters
  const txnFilter = { ...companyFilter };
  if (startDate || endDate) {
    txnFilter.createdAt = {};
    if (startDate) txnFilter.createdAt.$gte = startDate;
    if (endDate) txnFilter.createdAt.$lte = endDate;
  }

  let myBarcodeDocs = null;
  if (effectiveScope === 'mine' && mongoose.Types.ObjectId.isValid(currentUserId)) {
    const uidObj = new mongoose.Types.ObjectId(currentUserId);
    myBarcodeDocs = await Barcode.find({
      ...companyFilter,
      $or: [{ owner: uidObj }, { 'ownershipHistory.user': uidObj }],
    })
      .select('transactionId barcode owner ownershipHistory')
      .lean();
    const myBarcodeTxnIds = [...new Set(myBarcodeDocs.map((b) => b.transactionId).filter(Boolean))];
    const mineOr = [
      { requester: uidObj },
      { receiver: uidObj },
      { handler: uidObj },
      ...(myBarcodeTxnIds.length > 0 ? [{ transactionId: { $in: myBarcodeTxnIds } }] : []),
    ];
    if (txnFilter.$or) {
      txnFilter.$and = [{ $or: txnFilter.$or }, { $or: mineOr }];
      delete txnFilter.$or;
    } else {
      txnFilter.$or = mineOr;
    }
  }

  // Parallel base queries (do NOT .populate('department') because department is Mixed and legacy docs may store plain strings like "Software and Systems")
  const [departments, companyDoc, storeConfigDoc, transactions] = await Promise.all([
    Department.find(companyId ? { companyId } : {}).select('_id name').lean(),
    companyId && mongoose.Types.ObjectId.isValid(String(companyId))
      ? Company.findById(companyId).select('name companyName').lean().catch(() => null)
      : Promise.resolve(null),
    companyId ? StoreConfiguration.findOne({ companyId }).select('printerTypes').lean().catch(() => null) : Promise.resolve(null),
    Transaction.find(txnFilter)
      .populate('requester', 'fullName name employeeId employeeIdCode department')
      .populate('handler', 'fullName name employeeIdCode')
      .populate('receiver', 'fullName name employeeIdCode')
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  const deptMap = new Map();
  const deptNameToIdMap = new Map();
  departments.forEach((d) => {
    if (d?._id) {
      const idStr = String(d._id);
      const nameStr = String(d.name || '').trim();
      deptMap.set(idStr, nameStr);
      if (nameStr) deptNameToIdMap.set(nameStr.toLowerCase(), idStr);
    }
  });

  const resolveDeptName = (deptField) => {
    if (!deptField) return '—';
    if (typeof deptField === 'object') {
      if (deptField.name) return String(deptField.name);
      const id = String(deptField._id || deptField.id || '');
      return deptMap.get(id) || '—';
    }
    const str = String(deptField).trim();
    return deptMap.get(str) || str || '—';
  };

  const resolveDeptId = (deptField) => {
    if (!deptField) return '';
    if (typeof deptField === 'object') {
      const id = String(deptField._id || deptField.id || '');
      if (id) return id;
      if (deptField.name) return deptNameToIdMap.get(String(deptField.name).trim().toLowerCase()) || '';
      return '';
    }
    const str = String(deptField).trim();
    if (deptMap.has(str)) return str;
    return deptNameToIdMap.get(str.toLowerCase()) || str;
  };

  const txnIds = [...new Set(transactions.map((t) => t.transactionId).filter(Boolean))];
  const txnDbMap = new Map();
  transactions.forEach((t) => {
    if (t.transactionId) txnDbMap.set(String(t.transactionId), t);
  });

  // Batch fetch all related Barcodes, CloseRequests, Returns
  const barcodeQuery = {
    ...companyFilter,
    ...(txnIds.length > 0 ? { transactionId: { $in: txnIds } } : { _id: null }),
  };

  const [barcodes, closeRequests, returnDocs] = await Promise.all([
    txnIds.length > 0
      ? Barcode.find(barcodeQuery)
          .populate('owner', 'fullName name employeeId employeeIdCode department')
          .sort({ createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    txnIds.length > 0
      ? CloseRequest.find({ ...companyFilter, transactionId: { $in: txnIds } })
          .populate('approvedBy', 'fullName name employeeIdCode')
          .populate('requester', 'fullName name employeeIdCode')
          .sort({ approvedAt: -1, createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    txnIds.length > 0
      ? Return.find({ ...companyFilter, transactionId: { $in: txnIds } })
          .select('barcode transactionId status tallyVoucherNumber receivedAt updatedAt createdAt')
          .sort({ updatedAt: -1, createdAt: -1 })
          .lean()
      : Promise.resolve([]),
  ]);

  // Index CloseRequests per barcode (prefer 'approved', else latest non-rejected/cancelled)
  const closeByBarcode = new Map();
  const closePriority = { approved: 4, pending_store_acceptance: 3, pending_accounts_approval: 2, pending: 1, rejected: 0, cancelled: 0 };
  closeRequests.forEach((cr) => {
    const code = String(cr.barcode || '').trim().toUpperCase();
    if (!code) return;
    const prev = closeByBarcode.get(code);
    const prevScore = prev ? (closePriority[prev.status] ?? -1) : -1;
    const curScore = closePriority[cr.status] ?? -1;
    if (!prev || curScore > prevScore) {
      closeByBarcode.set(code, cr);
    }
  });

  // Index Returns per barcode (prefer completed)
  const returnByBarcode = new Map();
  returnDocs.forEach((r) => {
    const code = String(r.barcode || '').trim().toUpperCase();
    if (!code) return;
    const prev = returnByBarcode.get(code);
    if (!prev || (r.status === 'completed' && prev.status !== 'completed')) {
      returnByBarcode.set(code, r);
    }
  });

  // Group barcodes by transactionId (strictly filtering to own barcodes when scope === 'mine')
  const barcodesByTxn = new Map();
  barcodes.forEach((bc) => {
    if (effectiveScope === 'mine') {
      const parentTxn = txnDbMap.get(String(bc.transactionId || ''));
      const ownerId = getUserIdString(bc.owner);
      const isReqOfTxn = parentTxn && getUserIdString(parentTxn.requester) === currentUserId;
      const isHandlerOfTxn = parentTxn && getUserIdString(parentTxn.handler) === currentUserId;
      const isReceiverOfTxn = parentTxn && getUserIdString(parentTxn.receiver) === currentUserId;
      const inHistory = Array.isArray(bc.ownershipHistory) &&
        bc.ownershipHistory.some((h) => getUserIdString(h?.user) === currentUserId);
      if (ownerId !== currentUserId && !inHistory && !isReqOfTxn && !isHandlerOfTxn && !isReceiverOfTxn) {
        return;
      }
    }
    const key = String(bc.transactionId || '');
    if (!barcodesByTxn.has(key)) barcodesByTxn.set(key, []);
    barcodesByTxn.get(key).push(bc);
  });

  // Collect dynamic filter options (customers & printer types seen in data)
  const customerSet = new Set();
  const printerTypeSet = new Set(Array.isArray(storeConfigDoc?.printerTypes) ? storeConfigDoc.printerTypes.filter(Boolean) : []);

  const allRdcRows = [];
  const allDetailRows = [];

  for (const txn of transactions) {
    const txnIdStr = String(txn.transactionId || '');
    const txnBarcodes = barcodesByTxn.get(txnIdStr) || [];
    const reqId = getUserIdString(txn.requester);
    const reqName = getUserDisplayName(txn.requester);
    const reqCode = getUserEmpCode(txn.requester);
    const deptId = resolveDeptId(txn.department) || resolveDeptId(txn.requester?.department);
    const deptName = resolveDeptName(txn.department) !== '—'
      ? resolveDeptName(txn.department)
      : resolveDeptName(txn.requester?.department);

    const txnCustomers = new Set();
    const txnPrinters = new Set();
    if (txn.customerName && String(txn.customerName).trim()) {
      txnCustomers.add(String(txn.customerName).trim());
      customerSet.add(String(txn.customerName).trim());
    }
    if (txn.printerInfo?.printerType && String(txn.printerInfo.printerType).trim()) {
      txnPrinters.add(String(txn.printerInfo.printerType).trim());
      printerTypeSet.add(String(txn.printerInfo.printerType).trim());
    }

    const materialsList = Array.isArray(txn.materials) ? txn.materials.filter(Boolean) : [];
    materialsList.forEach((m) => {
      if (Array.isArray(m.units)) {
        m.units.forEach((u) => {
          if (u?.customerName && String(u.customerName).trim()) {
            txnCustomers.add(String(u.customerName).trim());
            customerSet.add(String(u.customerName).trim());
          }
          if (u?.printerInfo?.printerType && String(u.printerInfo.printerType).trim()) {
            txnPrinters.add(String(u.printerInfo.printerType).trim());
            printerTypeSet.add(String(u.printerInfo.printerType).trim());
          }
        });
      }
    });

    let activeCount = 0;
    let returnedCount = 0;
    let closedCount = 0;
    let dcInternalCount = 0;
    let dcFocCount = 0;
    let invoiceCount = 0;
    const convTypesSet = new Set();
    const convDocNums = [];
    const ownerIdsInTxn = new Set([reqId]);
    const bcDetailRowsForTxn = [];

    for (const bc of txnBarcodes) {
      const bcCode = String(bc.barcode || '').trim().toUpperCase();
      const cr = closeByBarcode.get(bcCode) || null;
      const ret = returnByBarcode.get(bcCode) || null;

      const ownerId = getUserIdString(bc.owner);
      const ownerName = getUserDisplayName(bc.owner);
      const ownerCode = getUserEmpCode(bc.owner);
      if (ownerId) ownerIdsInTxn.add(ownerId);

      const bcCust = String(cr?.customerName || bc.customerName || txn.customerName || '').trim();
      if (bcCust) {
        txnCustomers.add(bcCust);
        customerSet.add(bcCust);
      }

      const bcPrinterType = String(bc.printerInfo?.printerType || txn.printerInfo?.printerType || '').trim();
      const bcPrinterSerial = String(bc.printerInfo?.serialNumber || txn.printerInfo?.serialNumber || '').trim();
      if (bcPrinterType) {
        txnPrinters.add(bcPrinterType);
        printerTypeSet.add(bcPrinterType);
      }

      const bcStatusNorm = String(bc.status || '').toLowerCase().trim();
      if (bcStatusNorm === 'active') activeCount += 1;
      else if (bcStatusNorm === 'returned') returnedCount += 1;
      else if (bcStatusNorm === 'closed') closedCount += 1;

      const isApprovedConv = cr && cr.status === 'approved';
      const hasAnyConv = cr && !['rejected', 'cancelled'].includes(cr.status);
      const conversionType = hasAnyConv ? cr.documentType : 'RDC Only';
      const conversionStatus = hasAnyConv ? cr.status : '';

      if (isApprovedConv) {
        if (cr.documentType === 'DC Internal') dcInternalCount += 1;
        else if (cr.documentType === 'DC FOC') dcFocCount += 1;
        else if (cr.documentType === 'Invoice') invoiceCount += 1;
        convTypesSet.add(cr.documentType);
      }

      const safeInvoiceNum = (canViewInvoice && cr?.invoiceNumber) ? String(cr.invoiceNumber).trim() : '';
      const docNumDisplay = hasAnyConv
        ? (cr.documentType === 'Invoice' ? (safeInvoiceNum || (cr.tallyVoucherNumber || '—')) : (cr.tallyVoucherNumber || '—'))
        : '—';

      if (isApprovedConv && docNumDisplay !== '—') {
        convDocNums.push(`${cr.documentType}: ${docNumDisplay}`);
      }

      const convOrRetVoucher = (hasAnyConv && cr.tallyVoucherNumber)
        ? String(cr.tallyVoucherNumber).trim()
        : (ret?.tallyVoucherNumber ? String(ret.tallyVoucherNumber).trim() : '—');

      const closedDt = isApprovedConv
        ? (cr.approvedAt || cr.updatedAt || null)
        : (bcStatusNorm === 'returned' ? (ret?.receivedAt || ret?.updatedAt || null) : null);

      const isCustomerOwnedConv = Boolean(
        isApprovedConv && ['DC FOC', 'Invoice'].includes(cr.documentType)
      );
      const displayOwnerName = isCustomerOwnedConv
        ? (bcCust || 'Customer')
        : ownerName;
      const displayOwnerCode = isCustomerOwnedConv ? '' : ownerCode;

      bcDetailRowsForTxn.push({
        id: String(bc._id || `${txn._id}_${bcCode}`),
        transactionDbId: String(txn._id),
        transactionId: txnIdStr || String(txn._id),
        rdcDate: txn.createdAt || null,
        requesterId: reqId,
        requesterName: reqName,
        requesterCode: reqCode,
        departmentId: deptId,
        departmentName: deptName,
        barcode: bc.barcode || '—',
        materialName: bc.materialName || '—',
        unit: bc.unit || 'Nos',
        currentOwnerId: ownerId,
        currentOwnerName: displayOwnerName,
        currentOwnerCode: displayOwnerCode,
        _employeeOwnerName: ownerName,
        _employeeOwnerCode: ownerCode,
        customerName: bcCust || '—',
        printerType: bcPrinterType || '—',
        printerSerial: bcPrinterSerial || '',
        barcodeStatus: bc.status || 'Active',
        rdcStatus: txn.status || 'submitted',
        conversionType,
        conversionStatus,
        documentNumber: docNumDisplay,
        invoiceNumber: safeInvoiceNum,
        tallyDispatchVoucher: txn.tallyVoucherNumber ? String(txn.tallyVoucherNumber).trim() : '—',
        tallyConversionVoucher: convOrRetVoucher,
        closedDate: closedDt,
        approvedBy: isApprovedConv ? getUserDisplayName(cr.approvedBy) : '—',
      });
    }

    // If RDC has not yet generated barcodes (pre-dispatch / rejected), still represent it in detail view
    if (txnBarcodes.length === 0) {
      const matNames = materialsList.map((m) => `${m.name} (${m.quantity || 1})`).join(', ') || '—';
      const firstCust = [...txnCustomers][0] || '—';
      const firstPrinter = [...txnPrinters][0] || '—';
      bcDetailRowsForTxn.push({
        id: `txn_${txn._id}`,
        transactionDbId: String(txn._id),
        transactionId: txnIdStr || String(txn._id),
        rdcDate: txn.createdAt || null,
        requesterId: reqId,
        requesterName: reqName,
        requesterCode: reqCode,
        departmentId: deptId,
        departmentName: deptName,
        barcode: 'Not Dispatched',
        materialName: matNames,
        unit: '',
        currentOwnerId: reqId,
        currentOwnerName: reqName,
        currentOwnerCode: reqCode,
        customerName: firstCust,
        printerType: firstPrinter,
        printerSerial: txn.printerInfo?.serialNumber || '',
        barcodeStatus: humanizeStatus(txn.status),
        rdcStatus: txn.status || 'submitted',
        conversionType: 'RDC Only',
        conversionStatus: '',
        documentNumber: '—',
        invoiceNumber: '',
        tallyDispatchVoucher: txn.tallyVoucherNumber ? String(txn.tallyVoucherNumber).trim() : '—',
        tallyConversionVoucher: '—',
        closedDate: txn.closedAt || null,
        approvedBy: '—',
      });
    }

    const totalQty = materialsList.reduce((acc, m) => acc + (Number(m.quantity) || 0), 0);
    const materialsSummary = materialsList
      .map((m) => `${m.name || 'Item'} (${m.quantity || 1}${m.unit ? ` ${m.unit}` : ''})`)
      .join(', ') || '—';

    const rdcRow = {
      id: String(txn._id),
      transactionDbId: String(txn._id),
      transactionId: txnIdStr || String(txn._id),
      date: txn.createdAt || null,
      requesterId: reqId,
      requesterName: reqName,
      requesterCode: reqCode,
      departmentId: deptId,
      departmentName: deptName,
      purpose: txn.purpose || '—',
      customers: [...txnCustomers].join(', ') || '—',
      printerTypes: [...txnPrinters].join(', ') || '—',
      materialsSummary,
      totalQty,
      totalBarcodes: txnBarcodes.length,
      activeBarcodes: activeCount,
      returnedBarcodes: returnedCount,
      closedBarcodes: closedCount,
      convertedBarcodes: dcInternalCount + dcFocCount + invoiceCount,
      dcInternalCount,
      dcFocCount,
      invoiceCount,
      conversionTypes: [...convTypesSet],
      conversionDocsSummary: convDocNums.join(', ') || ([...convTypesSet].join(', ') || 'RDC Only'),
      expectedReturnDate: txn.dueDate || txn.expectedReturnDate || null,
      status: txn.status || 'submitted',
      tallyDispatchVoucher: txn.tallyVoucherNumber ? String(txn.tallyVoucherNumber).trim() : '—',
      _ownerIds: [...ownerIdsInTxn],
      _customersArr: [...txnCustomers],
      _printersArr: [...txnPrinters],
      _barcodesList: txnBarcodes.map((b) => String(b.barcode || '')),
    };

    allRdcRows.push(rdcRow);
    allDetailRows.push(...bcDetailRowsForTxn);
  }

  // Apply unified filters consistently across RDC rows and Detail rows
  const matchesDocType = (convType, convTypesArr) => {
    if (!documentTypeFilter || documentTypeFilter === 'all' || documentTypeFilter === 'ALL') return true;
    const f = documentTypeFilter.toLowerCase().trim();
    if (f === 'rdc' || f === 'rdc only' || f === 'rdc_only') {
      if (Array.isArray(convTypesArr)) return convTypesArr.length === 0;
      return String(convType || '').toLowerCase() === 'rdc only';
    }
    if (f === 'dc_all' || f === 'converted') {
      if (Array.isArray(convTypesArr)) return convTypesArr.length > 0;
      return ['dc internal', 'dc foc', 'invoice'].includes(String(convType || '').toLowerCase());
    }
    if (Array.isArray(convTypesArr)) {
      return convTypesArr.some((ct) => String(ct || '').toLowerCase() === f);
    }
    return String(convType || '').toLowerCase() === f;
  };

  const selectedDeptNameLower = departmentFilter && departmentFilter !== 'all' && departmentFilter !== 'ALL'
    ? String(deptMap.get(departmentFilter) || departmentFilter).trim().toLowerCase()
    : '';

  const filteredDetailRows = allDetailRows.filter((row) => {
    if (employeeIdFilter && employeeIdFilter !== 'all' && employeeIdFilter !== 'ALL') {
      if (row.requesterId !== employeeIdFilter && row.currentOwnerId !== employeeIdFilter) return false;
    }
    if (departmentFilter && departmentFilter !== 'all' && departmentFilter !== 'ALL') {
      const rowDeptNameLow = String(row.departmentName || '').trim().toLowerCase();
      if (row.departmentId !== departmentFilter && rowDeptNameLow !== selectedDeptNameLower) return false;
    }
    if (!matchStatusFilter(row.rdcStatus, statusFilter)) return false;
    if (barcodeStatusFilter && barcodeStatusFilter !== 'all' && barcodeStatusFilter !== 'ALL') {
      if (String(row.barcodeStatus || '').toLowerCase().trim() !== barcodeStatusFilter.toLowerCase().trim()) return false;
    }
    if (!matchesDocType(row.conversionType, null)) return false;
    if (customerFilter && customerFilter !== 'all') {
      if (!String(row.customerName || '').toLowerCase().includes(customerFilter)) return false;
    }
    if (printerTypeFilter && printerTypeFilter !== 'all') {
      if (!String(row.printerType || '').toLowerCase().includes(printerTypeFilter)) return false;
    }
    if (searchFilter) {
      const hay = [
        row.transactionId,
        row.barcode,
        row.materialName,
        row.requesterName,
        row.requesterCode,
        row.currentOwnerName,
        row.currentOwnerCode,
        row.departmentName,
        row.customerName,
        row.printerType,
        row.printerSerial,
        row.conversionType,
        row.documentNumber,
        row.tallyDispatchVoucher,
        row.tallyConversionVoucher,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchFilter)) return false;
    }
    return true;
  });

  const matchingTxnIdsFromDetail = new Set(filteredDetailRows.map((r) => r.transactionId));

  const filteredRdcRows = allRdcRows.filter((row) => {
    if (employeeIdFilter && employeeIdFilter !== 'all' && employeeIdFilter !== 'ALL') {
      if (!row._ownerIds.includes(employeeIdFilter)) return false;
    }
    if (departmentFilter && departmentFilter !== 'all' && departmentFilter !== 'ALL') {
      const rowDeptNameLow = String(row.departmentName || '').trim().toLowerCase();
      if (row.departmentId !== departmentFilter && rowDeptNameLow !== selectedDeptNameLower) return false;
    }
    if (!matchStatusFilter(row.status, statusFilter)) return false;
    if (barcodeStatusFilter && barcodeStatusFilter !== 'all' && barcodeStatusFilter !== 'ALL') {
      if (!matchingTxnIdsFromDetail.has(row.transactionId)) return false;
    }
    if (!matchesDocType(null, row.conversionTypes)) return false;
    if (customerFilter && customerFilter !== 'all') {
      if (!String(row.customers || '').toLowerCase().includes(customerFilter)) return false;
    }
    if (printerTypeFilter && printerTypeFilter !== 'all') {
      if (!String(row.printerTypes || '').toLowerCase().includes(printerTypeFilter)) return false;
    }
    if (searchFilter) {
      const hay = [
        row.transactionId,
        row.requesterName,
        row.requesterCode,
        row.departmentName,
        row.purpose,
        row.customers,
        row.printerTypes,
        row.materialsSummary,
        row.tallyDispatchVoucher,
        row.conversionDocsSummary,
        ...row._barcodesList,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchFilter)) return false;
    }
    return true;
  });

  // Build Employee-wise summary from filtered RDCs + filtered Detail rows
  const empSummaryMap = new Map();
  const ensureEmp = (empId, name, code, dept) => {
    const key = empId || name || 'unknown';
    if (!empSummaryMap.has(key)) {
      empSummaryMap.set(key, {
        id: key,
        employeeId: empId || '',
        employeeName: name || 'Unnamed',
        employeeCode: code || '—',
        departmentName: dept || '—',
        totalRDCs: 0,
        activeRDCs: 0,
        closedRDCs: 0,
        overdueRDCs: 0,
        totalBarcodes: 0,
        activeBarcodes: 0,
        returnedBarcodes: 0,
        dcInternalCount: 0,
        dcFocCount: 0,
        invoiceCount: 0,
      });
    }
    return empSummaryMap.get(key);
  };

  const nowTs = Date.now();
  filteredRdcRows.forEach((r) => {
    const entry = ensureEmp(r.requesterId, r.requesterName, r.requesterCode, r.departmentName);
    entry.totalRDCs += 1;
    const s = String(r.status || '').toLowerCase();
    if (['active', 'partially_returned', 'ready_for_return_checklist'].includes(s)) {
      entry.activeRDCs += 1;
      if (r.expectedReturnDate && new Date(r.expectedReturnDate).getTime() < nowTs) {
        entry.overdueRDCs += 1;
      }
    } else if (['closed', 'completed'].includes(s)) {
      entry.closedRDCs += 1;
    }
  });

  filteredDetailRows.forEach((d) => {
    if (d.barcode === 'Not Dispatched') return;
    const ownerKeyId = d.currentOwnerId || d.requesterId;
    const rawEmpOwnerName = d._employeeOwnerName || d.currentOwnerName;
    const ownerName = rawEmpOwnerName && rawEmpOwnerName !== '—' ? rawEmpOwnerName : d.requesterName;
    const ownerCode = d._employeeOwnerCode || d.requesterCode;
    const entry = ensureEmp(ownerKeyId, ownerName, ownerCode, d.departmentName);
    entry.totalBarcodes += 1;
    const bs = String(d.barcodeStatus || '').toLowerCase();
    if (bs === 'active') entry.activeBarcodes += 1;
    else if (bs === 'returned') entry.returnedBarcodes += 1;
    if (d.conversionStatus === 'approved') {
      if (d.conversionType === 'DC Internal') entry.dcInternalCount += 1;
      else if (d.conversionType === 'DC FOC') entry.dcFocCount += 1;
      else if (d.conversionType === 'Invoice') entry.invoiceCount += 1;
    }
  });

  const employeeRows = [...empSummaryMap.values()].sort(
    (a, b) => b.totalRDCs - a.totalRDCs || b.totalBarcodes - a.totalBarcodes
  );

  // Strip internal helper keys from rdcRows and detailRows
  const cleanRdcRows = filteredRdcRows.map(({ _ownerIds, _customersArr, _printersArr, _barcodesList, ...rest }) => rest);
  const cleanDetailRows = filteredDetailRows.map(({ _employeeOwnerName, _employeeOwnerCode, ...rest }) => rest);

  // Compute summary KPIs
  const realDetailBarcodes = filteredDetailRows.filter((d) => d.barcode !== 'Not Dispatched');
  const summary = {
    totalRDCs: cleanRdcRows.length,
    activeRDCs: cleanRdcRows.filter((r) => ['active', 'partially_returned', 'ready_for_return_checklist'].includes(String(r.status || '').toLowerCase())).length,
    pendingRDCs: cleanRdcRows.filter((r) => matchStatusFilter(r.status, 'pending') || matchStatusFilter(r.status, 'in_transit')).length,
    closedRDCs: cleanRdcRows.filter((r) => ['closed', 'completed'].includes(String(r.status || '').toLowerCase())).length,
    rejectedRDCs: cleanRdcRows.filter((r) => ['rejected', 'cancelled'].includes(String(r.status || '').toLowerCase())).length,
    totalBarcodes: realDetailBarcodes.length,
    activeBarcodes: realDetailBarcodes.filter((d) => String(d.barcodeStatus || '').toLowerCase() === 'active').length,
    returnedBarcodes: realDetailBarcodes.filter((d) => String(d.barcodeStatus || '').toLowerCase() === 'returned').length,
    closedBarcodes: realDetailBarcodes.filter((d) => String(d.barcodeStatus || '').toLowerCase() === 'closed').length,
    dcInternalCount: realDetailBarcodes.filter((d) => d.conversionStatus === 'approved' && d.conversionType === 'DC Internal').length,
    dcFocCount: realDetailBarcodes.filter((d) => d.conversionStatus === 'approved' && d.conversionType === 'DC FOC').length,
    invoiceCount: realDetailBarcodes.filter((d) => d.conversionStatus === 'approved' && d.conversionType === 'Invoice').length,
    totalEmployees: employeeRows.length,
  };

  let filterOptions = null;
  if (includeOptions && effectiveScope === 'all') {
    const empUsers = await User.find(companyId ? { $or: [{ companyId }, { company: companyId }] } : {})
      .select('_id fullName name employeeId employeeIdCode')
      .sort({ fullName: 1, name: 1 })
      .lean();
    filterOptions = {
      employees: empUsers.map((u) => ({
        _id: String(u._id),
        name: String(u.fullName || u.name || 'Unnamed').trim(),
        employeeIdCode: String(u.employeeIdCode || u.employeeId || '').trim(),
      })),
      departments: departments.map((d) => ({ _id: String(d._id), name: d.name || '' })),
      customers: [...customerSet].sort((a, b) => a.localeCompare(b)),
      printerTypes: [...printerTypeSet].sort((a, b) => a.localeCompare(b)),
    };
  }

  // Human-readable active filters description for Excel & PDF headers
  const activeFilterParts = [];
  if (startDate || endDate) {
    activeFilterParts.push(`Date: ${startDate ? formatReportDate(startDate) : 'Start'} to ${endDate ? formatReportDate(endDate) : 'Today'}`);
  }
  if (effectiveScope === 'mine') {
    activeFilterParts.push(`Employee: ${getUserDisplayName(req.user)}`);
  } else if (employeeIdFilter && employeeIdFilter !== 'all') {
    const matchRow = cleanRdcRows.find((r) => r.requesterId === employeeIdFilter) || filteredDetailRows.find((d) => d.currentOwnerId === employeeIdFilter);
    activeFilterParts.push(`Employee: ${matchRow?.requesterName || matchRow?.currentOwnerName || employeeIdFilter}`);
  }
  if (departmentFilter && departmentFilter !== 'all') {
    activeFilterParts.push(`Department: ${deptMap.get(departmentFilter) || departmentFilter}`);
  }
  if (statusFilter && statusFilter !== 'all') activeFilterParts.push(`RDC Status: ${humanizeStatus(statusFilter)}`);
  if (barcodeStatusFilter && barcodeStatusFilter !== 'all') activeFilterParts.push(`Barcode Status: ${humanizeStatus(barcodeStatusFilter)}`);
  if (documentTypeFilter && documentTypeFilter !== 'all') activeFilterParts.push(`Doc Type: ${documentTypeFilter}`);
  if (customerFilter) activeFilterParts.push(`Customer: ${req.query.customer}`);
  if (printerTypeFilter) activeFilterParts.push(`Printer: ${req.query.printerType}`);
  if (searchFilter) activeFilterParts.push(`Search: "${req.query.search}"`);

  return {
    mode,
    effectiveScope,
    canViewInvoice,
    companyName: companyDoc?.name || companyDoc?.companyName || 'Trucode ERP',
    activeFiltersSummary: activeFilterParts.length > 0 ? activeFilterParts.join('  |  ') : 'All Records (No Filters Applied)',
    rdcRows: cleanRdcRows,
    detailRows: cleanDetailRows,
    employeeRows,
    summary,
    filterOptions,
  };
};

exports.getUnifiedMaterialReport = async (req, res) => {
  try {
    const result = await buildUnifiedReportData(req);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 50));

    const sourceRows =
      result.mode === 'with_dc_invoice'
        ? result.detailRows
        : result.mode === 'employee_summary'
          ? result.employeeRows
          : result.rdcRows;

    const total = sourceRows.length;
    const startIdx = (page - 1) * limit;
    const paginatedRows = sourceRows.slice(startIdx, startIdx + limit);

    res.json({
      success: true,
      mode: result.mode,
      scope: result.effectiveScope,
      canViewInvoice: result.canViewInvoice,
      summary: result.summary,
      data: paginatedRows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      ...(result.filterOptions ? { filterOptions: result.filterOptions } : {}),
    });
  } catch (error) {
    console.error('Unified material report error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate material report.' });
  }
};

const styleExcelSheet = (sheet, title, companyName, filterSummary, kpiLine, columns, rows) => {
  const colCount = columns.length;
  sheet.columns = columns.map((c) => ({ key: c.key, width: c.width || 18 }));

  // Row 1: Title Banner
  const titleRow = sheet.addRow([`${companyName} — ${title}`]);
  sheet.mergeCells(1, 1, 1, colCount);
  titleRow.height = 28;
  titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 2: Filter & Generated Info
  const metaRow = sheet.addRow([`Generated: ${formatReportDateTime(new Date())}   |   ${filterSummary}`]);
  sheet.mergeCells(2, 1, 2, colCount);
  metaRow.height = 20;
  metaRow.getCell(1).font = { italic: true, size: 9.5, color: { argb: 'FF475569' } };
  metaRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  metaRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 3: KPI Summary Bar
  const kpiRow = sheet.addRow([kpiLine]);
  sheet.mergeCells(3, 1, 3, colCount);
  kpiRow.height = 22;
  kpiRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF3730A3' } };
  kpiRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
  kpiRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  // Row 4: Blank Spacer
  sheet.addRow([]);

  // Row 5: Column Headers
  const headerRow = sheet.addRow(columns.map((c) => c.header));
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF4338CA' } },
      bottom: { style: 'medium', color: { argb: 'FF312E81' } },
      left: { style: 'thin', color: { argb: 'FF6366F1' } },
      right: { style: 'thin', color: { argb: 'FF6366F1' } },
    };
  });

  // Data Rows
  rows.forEach((r, idx) => {
    const dataRow = sheet.addRow(r);
    dataRow.height = 20;
    const isAlt = idx % 2 === 1;
    dataRow.eachCell((cell, colNumber) => {
      const colCfg = columns[colNumber - 1];
      cell.font = { size: 9.5, color: { argb: 'FF1E293B' } };
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.alignment = {
        vertical: 'middle',
        horizontal: colCfg?.align || 'left',
        wrapText: true,
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  sheet.views = [{ state: 'frozen', ySplit: 5 }];
  sheet.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: 5, column: colCount },
  };
};

exports.exportUnifiedMaterialExcel = async (req, res) => {
  try {
    const result = await buildUnifiedReportData(req);
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Trucode ERP';
    workbook.created = new Date();

    const s = result.summary;
    const kpiLine = `Total RDCs: ${s.totalRDCs}   |   Total Barcodes: ${s.totalBarcodes}   |   Active: ${s.activeBarcodes}   |   Returned: ${s.returnedBarcodes}   |   DC Internal: ${s.dcInternalCount}   |   DC FOC: ${s.dcFocCount}   |   Invoice: ${s.invoiceCount}`;

    const rdcColumns = [
      { header: 'RDC No.', key: 'transactionId', width: 20 },
      { header: 'Date', key: 'date', width: 14, align: 'center' },
      { header: 'Requester', key: 'requesterName', width: 22 },
      { header: 'Emp ID', key: 'requesterCode', width: 14, align: 'center' },
      { header: 'Department', key: 'departmentName', width: 20 },
      { header: 'Purpose', key: 'purpose', width: 16 },
      { header: 'Customer(s)', key: 'customers', width: 24 },
      { header: 'Materials & Qty', key: 'materialsSummary', width: 34 },
      { header: 'Total Barcodes', key: 'totalBarcodes', width: 14, align: 'center' },
      { header: 'Active', key: 'activeBarcodes', width: 10, align: 'center' },
      { header: 'Returned', key: 'returnedBarcodes', width: 10, align: 'center' },
      { header: 'Converted (DC/Inv)', key: 'convertedBarcodes', width: 16, align: 'center' },
      { header: 'Expected Return', key: 'expectedReturnDate', width: 16, align: 'center' },
      { header: 'Status', key: 'status', width: 18, align: 'center' },
      { header: 'Tally Dispatch Voucher', key: 'tallyDispatchVoucher', width: 22 },
    ];

    const mappedRdcRows = result.rdcRows.map((r) => ({
      transactionId: r.transactionId,
      date: formatReportDate(r.date),
      requesterName: r.requesterName,
      requesterCode: r.requesterCode || '—',
      departmentName: r.departmentName,
      purpose: r.purpose,
      customers: r.customers,
      materialsSummary: r.materialsSummary,
      totalBarcodes: r.totalBarcodes,
      activeBarcodes: r.activeBarcodes,
      returnedBarcodes: r.returnedBarcodes,
      convertedBarcodes: r.convertedBarcodes,
      expectedReturnDate: formatReportDate(r.expectedReturnDate),
      status: humanizeStatus(r.status),
      tallyDispatchVoucher: r.tallyDispatchVoucher,
    }));

    const detailColumns = [
      { header: 'RDC No.', key: 'transactionId', width: 18 },
      { header: 'RDC Date', key: 'rdcDate', width: 14, align: 'center' },
      { header: 'Requester', key: 'requesterName', width: 20 },
      { header: 'Department', key: 'departmentName', width: 18 },
      { header: 'Barcode', key: 'barcode', width: 16 },
      { header: 'Material Name', key: 'materialName', width: 26 },
      { header: 'Current Owner', key: 'currentOwnerName', width: 20 },
      { header: 'Customer Name', key: 'customerName', width: 22 },
      { header: 'Printer Type / Serial', key: 'printerDisplay', width: 22 },
      { header: 'Barcode Status', key: 'barcodeStatus', width: 16, align: 'center' },
      { header: 'Conversion Type', key: 'conversionType', width: 16, align: 'center' },
      ...(result.canViewInvoice ? [{ header: 'DC / Invoice No.', key: 'documentNumber', width: 20 }] : []),
      { header: 'Tally Dispatch Voucher', key: 'tallyDispatchVoucher', width: 20 },
      { header: 'Tally Conv / Return Voucher', key: 'tallyConversionVoucher', width: 22 },
      { header: 'Closed Date', key: 'closedDate', width: 14, align: 'center' },
      { header: 'Approved By', key: 'approvedBy', width: 20 },
    ];

    const mappedDetailRows = result.detailRows.map((d) => ({
      transactionId: d.transactionId,
      rdcDate: formatReportDate(d.rdcDate),
      requesterName: d.requesterName,
      departmentName: d.departmentName,
      barcode: d.barcode,
      materialName: d.materialName,
      currentOwnerName: d.currentOwnerName,
      customerName: d.customerName,
      printerDisplay: d.printerSerial ? `${d.printerType} (${d.printerSerial})` : d.printerType,
      barcodeStatus: humanizeStatus(d.barcodeStatus),
      conversionType: d.conversionType,
      ...(result.canViewInvoice ? { documentNumber: d.documentNumber } : {}),
      tallyDispatchVoucher: d.tallyDispatchVoucher,
      tallyConversionVoucher: d.tallyConversionVoucher,
      closedDate: formatReportDate(d.closedDate),
      approvedBy: d.approvedBy,
    }));

    const empColumns = [
      { header: 'Employee Name', key: 'employeeName', width: 24 },
      { header: 'Emp ID', key: 'employeeCode', width: 15, align: 'center' },
      { header: 'Department', key: 'departmentName', width: 20 },
      { header: 'Total RDCs', key: 'totalRDCs', width: 13, align: 'center' },
      { header: 'Active RDCs', key: 'activeRDCs', width: 13, align: 'center' },
      { header: 'Closed RDCs', key: 'closedRDCs', width: 13, align: 'center' },
      { header: 'Overdue RDCs', key: 'overdueRDCs', width: 14, align: 'center' },
      { header: 'Total Barcodes', key: 'totalBarcodes', width: 15, align: 'center' },
      { header: 'Active Items', key: 'activeBarcodes', width: 14, align: 'center' },
      { header: 'Returned', key: 'returnedBarcodes', width: 12, align: 'center' },
      { header: 'DC Internal', key: 'dcInternalCount', width: 13, align: 'center' },
      { header: 'DC FOC', key: 'dcFocCount', width: 11, align: 'center' },
      { header: 'Invoice', key: 'invoiceCount', width: 11, align: 'center' },
    ];

    if (result.mode === 'with_dc_invoice') {
      const sheet1 = workbook.addWorksheet('DC & Invoice Details');
      styleExcelSheet(sheet1, 'Material Transactions with DC & Invoice Report', result.companyName, result.activeFiltersSummary, kpiLine, detailColumns, mappedDetailRows);
      const sheet2 = workbook.addWorksheet('RDC Summary');
      styleExcelSheet(sheet2, 'Whole RDC Transactions Summary', result.companyName, result.activeFiltersSummary, kpiLine, rdcColumns, mappedRdcRows);
    } else if (result.mode === 'employee_summary') {
      const sheet = workbook.addWorksheet('Employee Summary');
      styleExcelSheet(sheet, 'Employee-Wise Material Movement Summary', result.companyName, result.activeFiltersSummary, kpiLine, empColumns, result.employeeRows);
    } else {
      const sheet = workbook.addWorksheet('Whole RDC Transactions');
      styleExcelSheet(sheet, 'Whole RDC Transactions Report', result.companyName, result.activeFiltersSummary, kpiLine, rdcColumns, mappedRdcRows);
    }

    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `Material_Report_${result.mode}_${dateTag}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export unified material Excel error:', error);
    res.status(500).json({ success: false, message: 'Failed to export Excel report.' });
  }
};

exports.exportUnifiedMaterialPdf = async (req, res) => {
  try {
    const result = await buildUnifiedReportData(req);
    const PDFDocument = require('pdfkit');

    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 28,
      bufferPages: true,
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `Material_Report_${result.mode}_${dateTag}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    doc.pipe(res);

    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const margin = 28;
    const usableW = pageW - margin * 2;

    const titleMap = {
      rdc_only: 'Whole RDC Transactions Report',
      with_dc_invoice: 'Material Transactions with DC & Invoice Report',
      employee_summary: 'Employee-Wise Material Movement Summary',
    };
    const reportTitle = titleMap[result.mode] || 'Material Movement Report';
    const s = result.summary;

    // Header Banner
    doc.save();
    doc.roundedRect(margin, margin, usableW, 48, 6).fill('#312E81');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(14).text(reportTitle, margin + 14, margin + 10, { width: usableW - 220 });
    doc.fillColor('#C7D2FE').font('Helvetica').fontSize(8.5).text(
      `${result.companyName}  •  Generated: ${formatReportDateTime(new Date())}`,
      margin + 14,
      margin + 29,
      { width: usableW - 28 }
    );
    doc.restore();

    // Filter Strip
    let curY = margin + 56;
    doc.save();
    doc.roundedRect(margin, curY, usableW, 20, 4).fill('#F1F5F9');
    doc.fillColor('#475569').font('Helvetica').fontSize(7.5).text(
      `Filters: ${result.activeFiltersSummary}`,
      margin + 8,
      curY + 6,
      { width: usableW - 16, ellipsis: true, lineBreak: false }
    );
    doc.restore();
    curY += 26;

    // KPI Cards Row
    const kpiBoxes = [
      { label: 'Total RDCs', value: String(s.totalRDCs), bg: '#EEF2FF', fg: '#3730A3' },
      { label: 'Total Barcodes', value: String(s.totalBarcodes), bg: '#F0F9FF', fg: '#0369A1' },
      { label: 'Active', value: String(s.activeBarcodes), bg: '#ECFDF5', fg: '#047857' },
      { label: 'Returned', value: String(s.returnedBarcodes), bg: '#FFFBEB', fg: '#B45309' },
      { label: 'DC Internal', value: String(s.dcInternalCount), bg: '#F5F3FF', fg: '#6D28D9' },
      { label: 'DC FOC', value: String(s.dcFocCount), bg: '#FDF2F8', fg: '#BE185D' },
      { label: 'Invoice', value: String(s.invoiceCount), bg: '#EFF6FF', fg: '#1D4ED8' },
    ];
    const gap = 6;
    const boxW = (usableW - gap * (kpiBoxes.length - 1)) / kpiBoxes.length;
    kpiBoxes.forEach((k, i) => {
      const bx = margin + i * (boxW + gap);
      doc.save();
      doc.roundedRect(bx, curY, boxW, 34, 5).fill(k.bg);
      doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(6.5).text(k.label.toUpperCase(), bx + 6, curY + 5, { width: boxW - 12, align: 'center' });
      doc.fillColor(k.fg).font('Helvetica-Bold').fontSize(12).text(k.value, bx + 6, curY + 15, { width: boxW - 12, align: 'center' });
      doc.restore();
    });
    curY += 42;

    // Prepare Table Columns & Rows based on mode
    let columns = [];
    let tableRows = [];

    if (result.mode === 'with_dc_invoice') {
      columns = [
        { label: 'RDC No.', w: 72 },
        { label: 'Date', w: 50, align: 'center' },
        { label: 'Requester', w: 68 },
        { label: 'Barcode', w: 62 },
        { label: 'Material', w: 96 },
        { label: 'Owner', w: 66 },
        { label: 'Customer', w: 78 },
        { label: 'BC Status', w: 54, align: 'center' },
        { label: 'Conv. Type', w: 56, align: 'center' },
        ...(result.canViewInvoice ? [{ label: 'DC / Inv No.', w: 66 }] : []),
        { label: 'Tally Voucher', w: 66 },
        { label: 'Closed', w: 52, align: 'center' },
      ];
      tableRows = result.detailRows.map((d) => [
        d.transactionId,
        formatReportDate(d.rdcDate),
        d.requesterName,
        d.barcode,
        d.materialName,
        d.currentOwnerName,
        d.customerName,
        humanizeStatus(d.barcodeStatus),
        d.conversionType,
        ...(result.canViewInvoice ? [d.documentNumber] : []),
        d.tallyConversionVoucher !== '—' ? d.tallyConversionVoucher : d.tallyDispatchVoucher,
        formatReportDate(d.closedDate),
      ]);
    } else if (result.mode === 'employee_summary') {
      columns = [
        { label: 'Employee Name', w: 120 },
        { label: 'Emp ID', w: 65, align: 'center' },
        { label: 'Department', w: 105 },
        { label: 'Total RDCs', w: 56, align: 'center' },
        { label: 'Active RDCs', w: 56, align: 'center' },
        { label: 'Closed RDCs', w: 56, align: 'center' },
        { label: 'Overdue', w: 52, align: 'center' },
        { label: 'Barcodes', w: 54, align: 'center' },
        { label: 'Active', w: 48, align: 'center' },
        { label: 'Returned', w: 52, align: 'center' },
        { label: 'DC Int.', w: 44, align: 'center' },
        { label: 'DC FOC', w: 44, align: 'center' },
        { label: 'Invoice', w: 44, align: 'center' },
      ];
      tableRows = result.employeeRows.map((e) => [
        e.employeeName,
        e.employeeCode,
        e.departmentName,
        String(e.totalRDCs),
        String(e.activeRDCs),
        String(e.closedRDCs),
        String(e.overdueRDCs),
        String(e.totalBarcodes),
        String(e.activeBarcodes),
        String(e.returnedBarcodes),
        String(e.dcInternalCount),
        String(e.dcFocCount),
        String(e.invoiceCount),
      ]);
    } else {
      columns = [
        { label: 'RDC No.', w: 76 },
        { label: 'Date', w: 52, align: 'center' },
        { label: 'Requester', w: 78 },
        { label: 'Department', w: 72 },
        { label: 'Customer(s)', w: 86 },
        { label: 'Materials & Qty', w: 132 },
        { label: 'Items', w: 36, align: 'center' },
        { label: 'Act/Ret/Conv', w: 58, align: 'center' },
        { label: 'Exp. Return', w: 54, align: 'center' },
        { label: 'Status', w: 66, align: 'center' },
        { label: 'Tally Voucher', w: 76 },
      ];
      tableRows = result.rdcRows.map((r) => [
        r.transactionId,
        formatReportDate(r.date),
        r.requesterCode ? `${r.requesterName} (${r.requesterCode})` : r.requesterName,
        r.departmentName,
        r.customers,
        r.materialsSummary,
        String(r.totalBarcodes),
        `${r.activeBarcodes}/${r.returnedBarcodes}/${r.convertedBarcodes}`,
        formatReportDate(r.expectedReturnDate),
        humanizeStatus(r.status),
        r.tallyDispatchVoucher,
      ]);
    }

    // Scale column widths proportionally to fit usableW exactly
    const rawSum = columns.reduce((acc, c) => acc + c.w, 0);
    const scale = usableW / rawSum;
    columns = columns.map((c) => ({ ...c, w: c.w * scale }));

    const drawTableHeader = (y) => {
      const hHeight = 20;
      doc.save();
      doc.rect(margin, y, usableW, hHeight).fill('#4F46E5');
      let x = margin;
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7);
      columns.forEach((col) => {
        doc.text(col.label, x + 3, y + 6, { width: col.w - 6, align: col.align || 'left', lineBreak: false, ellipsis: true });
        x += col.w;
      });
      doc.restore();
      return y + hHeight;
    };

    curY = drawTableHeader(curY);
    const footerReserved = 26;

    if (tableRows.length === 0) {
      doc.save();
      doc.rect(margin, curY, usableW, 28).strokeColor('#E2E8F0').stroke();
      doc.fillColor('#64748B').font('Helvetica').fontSize(8.5).text('No matching records found for the selected filters.', margin, curY + 9, { width: usableW, align: 'center' });
      doc.restore();
    } else {
      tableRows.forEach((rowCells, rIdx) => {
        doc.font('Helvetica').fontSize(6.8);
        let maxCellH = 16;
        rowCells.forEach((val, cIdx) => {
          const h = doc.heightOfString(String(val ?? '—'), { width: Math.max(10, columns[cIdx].w - 6) });
          if (h + 7 > maxCellH) maxCellH = Math.min(48, h + 7);
        });

        if (curY + maxCellH > pageH - margin - footerReserved) {
          doc.addPage({ size: 'A4', layout: 'landscape', margin });
          curY = drawTableHeader(margin);
        }

        doc.save();
        if (rIdx % 2 === 1) {
          doc.rect(margin, curY, usableW, maxCellH).fill('#F8FAFC');
        }
        doc.rect(margin, curY, usableW, maxCellH).lineWidth(0.4).strokeColor('#E2E8F0').stroke();

        let x = margin;
        doc.fillColor('#1E293B').font('Helvetica').fontSize(6.8);
        rowCells.forEach((val, cIdx) => {
          const col = columns[cIdx];
          if (cIdx > 0) {
            doc.moveTo(x, curY).lineTo(x, curY + maxCellH).lineWidth(0.3).strokeColor('#E2E8F0').stroke();
          }
          doc.text(String(val ?? '—'), x + 3, curY + 4, {
            width: Math.max(8, col.w - 6),
            height: maxCellH - 5,
            align: col.align || 'left',
            ellipsis: true,
          });
          x += col.w;
        });
        doc.restore();
        curY += maxCellH;
      });
    }

    // Stamp page numbers on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.save();
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(7.5).text(
        `${result.companyName} — ${reportTitle}`,
        margin,
        pageH - margin - 10,
        { width: usableW / 2, align: 'left', lineBreak: false }
      );
      doc.text(
        `Page ${i + 1} of ${range.count}`,
        margin + usableW / 2,
        pageH - margin - 10,
        { width: usableW / 2, align: 'right', lineBreak: false }
      );
      doc.restore();
    }

    doc.end();
  } catch (error) {
    console.error('Export unified material PDF error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to export PDF report.' });
    }
  }
};
