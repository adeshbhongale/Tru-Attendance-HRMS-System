const mongoose = require('mongoose');
const Barcode = require('../models/Barcode');
const CloseRequest = require('../models/CloseRequest');
const Return = require('../models/Return');
const Department = require('../../../models/Department');
const Company = require('../../../models/Company');
const StoreConfiguration = require('../../../models/StoreConfiguration');

const formatDate = (d) => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch (_) {
    return '—';
  }
};

const formatDateTime = (d) => {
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

const formatUser = (u) => {
  if (!u || typeof u !== 'object') return 'N/A';
  const name = String(u.fullName || u.name || '').trim();
  const code = String(u.employeeIdCode || u.employeeId || '').trim();
  if (!name) return 'N/A';
  return code ? `${name} (${code})` : name;
};

const resolveDepartmentName = async (deptVal) => {
  if (!deptVal) return 'N/A';
  if (typeof deptVal === 'object') {
    if (deptVal.name) return String(deptVal.name).trim();
    const id = String(deptVal._id || deptVal.id || '').trim();
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      const doc = await Department.findById(id).select('name').lean().catch(() => null);
      if (doc?.name) return doc.name;
    }
    return 'N/A';
  }
  const str = String(deptVal).trim();
  if (!str) return 'N/A';
  if (mongoose.Types.ObjectId.isValid(str)) {
    const doc = await Department.findById(str).select('name').lean().catch(() => null);
    if (doc?.name) return doc.name;
  }
  // Legacy plain-string department name (e.g., "Software and Systems")
  return str;
};

const canUserViewInvoice = async (user, companyId) => {
  const role = String(user?.role || '').toLowerCase().trim();
  const roleNorm = role.replace(/[-_ ]/g, '');
  const roleCode = String(user?.roleCode || '').toUpperCase().trim().replace(/[-\s]/g, '_');
  const adminType = String(user?.departmentAdminType || user?.adminType || '').toLowerCase().trim();
  const desig = String(user?.designation || '').toLowerCase().trim();

  const isExecRole =
    !['TCCA1', 'TCSA1', 'COMPANY_ADMIN', 'SUPER_ADMIN'].includes(roleCode) && (
      /^[A-Z]{2,5}[A-Z]{2}\d{1,2}[A-Z]$/i.test(roleCode) ||
      (Number.isFinite(Number(user?.roleLevel)) && Number(user.roleLevel) >= 1) ||
      desig === 'management'
    );

  if (
    user?.isSuperAdmin === true ||
    user?.scope === 'GLOBAL' ||
    ['super_admin', 'superadmin', 'company_admin', 'companyadmin', 'store', 'store_admin', 'store_manager', 'store_team_lead', 'tcstr1', 'accounts', 'account_admin', 'accounts_admin', 'account', 'finance', 'tcacc1', 'tcacc2'].includes(role) ||
    ['superadmin', 'companyadmin', 'storeadmin', 'storemanager', 'storeteamlead', 'accountadmin', 'accountsadmin'].includes(roleNorm) ||
    ['TCSA1', 'TCCA1', 'SUPER_ADMIN', 'COMPANY_ADMIN', 'STORE_ADMIN', 'TCSTR1', 'TCST7A', 'ACCOUNT_ADMIN', 'ACCOUNTS_ADMIN', 'TCACC1', 'TCACC2', 'FINANCE'].includes(roleCode) ||
    (role === 'admin' && !isExecRole) ||
    (role === 'department_admin' && ['store', 'warehouse', 'accounts', 'account', 'finance'].includes(adminType))
  ) {
    return true;
  }

  if (companyId && user?._id) {
    const sc = await StoreConfiguration.findOne({ companyId }).select('teamLead').lean().catch(() => null);
    if (sc?.teamLead && String(sc.teamLead) === String(user._id)) return true;
  }
  return false;
};

const loadBarcodeExportPayload = async (req) => {
  const { barcode } = req.params;
  const companyId = req.tenant?.companyId || req.user?.companyId || null;
  const normalizedBarcode = barcode ? barcode.trim().toUpperCase() : '';
  if (!normalizedBarcode) return null;

  const escaped = normalizedBarcode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filter = {
    barcode: new RegExp(`^${escaped}$`, 'i'),
    ...(companyId ? { $or: [{ companyId }, { companyId: null }] } : {}),
  };

  // Do NOT .populate('ownerDepartment') — it is Mixed and may contain plain strings like "Software and Systems"
  const bc = await Barcode.findOne(filter)
    .populate('owner', 'fullName name employeeId employeeIdCode department designation')
    .populate('history.user', 'fullName name employeeId employeeIdCode')
    .populate({
      path: 'transaction',
      populate: [
        { path: 'requester', select: 'fullName name employeeId employeeIdCode department' },
        { path: 'teamLead', select: 'fullName name employeeId employeeIdCode' },
        { path: 'managementApprover', select: 'fullName name employeeId employeeIdCode' },
      ],
    })
    .lean();

  if (!bc) return null;

  const [deptName, closeReq, returnDoc, companyDoc, allowInvoice] = await Promise.all([
    resolveDepartmentName(bc.ownerDepartment || bc.owner?.department || bc.transaction?.department),
    CloseRequest.findOne({
      barcode: new RegExp(`^${escaped}$`, 'i'),
      status: { $nin: ['rejected', 'cancelled'] },
      ...(companyId ? { $or: [{ companyId }, { companyId: null }] } : {}),
    })
      .populate('approvedBy', 'fullName name employeeId employeeIdCode')
      .sort({ status: 1, approvedAt: -1, createdAt: -1 })
      .lean()
      .catch(() => null),
    Return.findOne({
      barcode: new RegExp(`^${escaped}$`, 'i'),
      ...(companyId ? { $or: [{ companyId }, { companyId: null }] } : {}),
    })
      .sort({ receivedAt: -1, updatedAt: -1 })
      .lean()
      .catch(() => null),
    companyId && mongoose.Types.ObjectId.isValid(String(companyId))
      ? Company.findById(companyId).select('name companyName').lean().catch(() => null)
      : Promise.resolve(null),
    canUserViewInvoice(req.user, companyId),
  ]);

  const material = (bc.transaction?.materials || []).find((m) =>
    (m?.barcodes || []).some((b) => String(b?.barcode || b || '').trim().toUpperCase() === normalizedBarcode)
  );
  const price = Number(bc.price || material?.price || 0);
  const customerName = String(closeReq?.customerName || bc.customerName || bc.transaction?.customerName || '').trim() || 'N/A';
  const printerType = String(bc.printerInfo?.printerType || bc.transaction?.printerInfo?.printerType || '').trim();
  const printerSerial = String(bc.printerInfo?.serialNumber || bc.transaction?.printerInfo?.serialNumber || '').trim();
  const printerBarcode = String(bc.printerInfo?.barcode || bc.transaction?.printerInfo?.barcode || '').trim();
  const printerDisplay = [printerType, printerSerial ? `SN: ${printerSerial}` : '', printerBarcode ? `BC: ${printerBarcode}` : '']
    .filter(Boolean)
    .join(' • ') || 'N/A';

  const isCustomerOwnedConversion = Boolean(
    closeReq &&
    closeReq.status === 'approved' &&
    ['DC FOC', 'Invoice'].includes(closeReq.documentType)
  );
  const currentOwnerDisplay = isCustomerOwnedConversion
    ? (customerName && customerName !== 'N/A' ? customerName : 'Customer')
    : formatUser(bc.owner);
  const currentDeptDisplay = isCustomerOwnedConversion ? 'Customer' : deptName;

  const hasConversion = closeReq && !['rejected', 'cancelled'].includes(closeReq.status);
  const safeInvoiceNo = allowInvoice && closeReq?.invoiceNumber ? String(closeReq.invoiceNumber).trim() : '';

  const historyRows = Array.isArray(bc.history)
    ? bc.history.map((h) => ({
        date: formatDateTime(h.timestamp),
        action: String(h.action || 'Event'),
        user: formatUser(h.user),
        remarks: String(h.remarks || '—'),
      }))
    : [];

  return {
    bc,
    price,
    deptName: currentDeptDisplay,
    currentOwnerDisplay,
    customerName,
    printerDisplay,
    companyName: companyDoc?.name || companyDoc?.companyName || 'Trucode ERP',
    tallyDispatchVoucher: bc.transaction?.tallyVoucherNumber || '—',
    conversionType: hasConversion ? `${closeReq.documentType} (${closeReq.status})` : 'None (RDC)',
    invoiceNumber: safeInvoiceNo,
    allowInvoice,
    conversionVoucher: (hasConversion && closeReq.tallyVoucherNumber)
      ? closeReq.tallyVoucherNumber
      : (returnDoc?.tallyVoucherNumber || '—'),
    approvedBy: closeReq?.approvedBy ? formatUser(closeReq.approvedBy) : '—',
    closedDate: closeReq?.approvedAt ? formatDate(closeReq.approvedAt) : (returnDoc?.receivedAt ? formatDate(returnDoc.receivedAt) : '—'),
    historyRows,
  };
};

exports.exportBarcodeToExcel = async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const payload = await loadBarcodeExportPayload(req);
    if (!payload) {
      return res.status(404).json({ message: 'Barcode not found.' });
    }

    const { bc, price, deptName, currentOwnerDisplay, customerName, printerDisplay, companyName, tallyDispatchVoucher, conversionType, invoiceNumber, allowInvoice, conversionVoucher, approvedBy, closedDate, historyRows } = payload;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Trucode ERP';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet(`Barcode_${bc.barcode}`);
    sheet.columns = [
      { key: 'field', width: 28 },
      { key: 'value', width: 58 },
    ];

    // Title Banner
    const titleRow = sheet.addRow([`${companyName} — Barcode Details Report (${bc.barcode})`]);
    sheet.mergeCells(1, 1, 1, 2);
    titleRow.height = 28;
    titleRow.getCell(1).font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
    titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
    titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    const metaRow = sheet.addRow([`Generated: ${formatDateTime(new Date())}`]);
    sheet.mergeCells(2, 1, 2, 2);
    metaRow.height = 20;
    metaRow.getCell(1).font = { italic: true, size: 9.5, color: { argb: 'FF475569' } };
    metaRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    metaRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    sheet.addRow([]);

    const headerRow = sheet.addRow(['Field', 'Value']);
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10.5 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
      cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    });

    const addSectionHeader = (label) => {
      const r = sheet.addRow([label, '']);
      sheet.mergeCells(r.number, 1, r.number, 2);
      r.height = 21;
      r.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF3730A3' } };
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
      r.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    };

    const addFieldRow = (field, value) => {
      const r = sheet.addRow({ field, value: value ?? 'N/A' });
      r.height = 20;
      r.getCell(1).font = { bold: true, size: 9.5, color: { argb: 'FF334155' } };
      r.getCell(2).font = { size: 9.5, color: { argb: 'FF0F172A' } };
      r.eachCell((cell) => {
        cell.alignment = { vertical: 'middle', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
    };

    addSectionHeader('General & Material Details');
    addFieldRow('Barcode Serial ID', bc.barcode);
    addFieldRow('Material Name', bc.materialName || 'N/A');
    addFieldRow('Status', String(bc.status || 'Active').toUpperCase());
    addFieldRow('Price (Valuation)', `₹${price.toLocaleString('en-IN')}`);
    addFieldRow('Transaction ID (RDC)', bc.transactionId || 'N/A');
    addFieldRow('Initial Challan Date', formatDate(bc.createdAt));
    addFieldRow('Purpose', bc.purpose || bc.transaction?.purpose || 'N/A');
    addFieldRow('Customer Name', customerName);
    addFieldRow('Printer Details', printerDisplay);

    addSectionHeader('Parties & Custody Details');
    addFieldRow('Requester / Sender', formatUser(bc.transaction?.requester));
    addFieldRow('Team Lead', formatUser(bc.transaction?.teamLead));
    addFieldRow('Management Approver', formatUser(bc.transaction?.managementApprover));
    addFieldRow('Current Owner', currentOwnerDisplay);
    addFieldRow('Current Department', deptName);

    addSectionHeader('Conversion & Tally Voucher Details');
    addFieldRow('Tally Dispatch Voucher', tallyDispatchVoucher);
    addFieldRow('Conversion Type', conversionType);
    if (allowInvoice && invoiceNumber) {
      addFieldRow('Invoice Number', invoiceNumber);
    }
    addFieldRow('Conversion / Return Tally Voucher', conversionVoucher);
    addFieldRow('Approved / Closed By', approvedBy);
    addFieldRow('Closed / Returned Date', closedDate);

    // Sheet 2: Lifecycle Timeline
    if (historyRows.length > 0) {
      const histSheet = workbook.addWorksheet('Lifecycle History');
      histSheet.columns = [
        { header: 'Date & Time', key: 'date', width: 24 },
        { header: 'Action', key: 'action', width: 28 },
        { header: 'User', key: 'user', width: 28 },
        { header: 'Remarks', key: 'remarks', width: 45 },
      ];
      histSheet.getRow(1).eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      });
      historyRows.forEach((h) => histSheet.addRow(h));
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Barcode_${bc.barcode}.xlsx"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export barcode to excel error:', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Failed to export barcode to Excel.', error: error.message });
    }
  }
};

exports.exportBarcodeToPDF = async (req, res) => {
  try {
    const PDFDocument = require('pdfkit');
    const payload = await loadBarcodeExportPayload(req);
    if (!payload) {
      return res.status(404).json({ message: 'Barcode not found.' });
    }

    const { bc, price, deptName, currentOwnerDisplay, customerName, printerDisplay, companyName, tallyDispatchVoucher, conversionType, invoiceNumber, allowInvoice, conversionVoucher, approvedBy, closedDate, historyRows } = payload;

    const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Barcode_${bc.barcode}.pdf"`);
    doc.pipe(res);

    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const margin = 36;
    const usableW = pageW - margin * 2;

    // Branded Header Banner
    doc.save();
    doc.roundedRect(margin, margin, usableW, 54, 6).fill('#312E81');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text(`Barcode Details Report — ${bc.barcode}`, margin + 14, margin + 11, { width: usableW - 28 });
    doc.fillColor('#C7D2FE').font('Helvetica').fontSize(8.5).text(
      `${companyName}  •  Generated: ${formatDateTime(new Date())}`,
      margin + 14,
      margin + 32,
      { width: usableW - 28 }
    );
    doc.restore();

    let curY = margin + 66;
    const footerReserved = 28;

    const ensureSpace = (needed) => {
      if (curY + needed > pageH - margin - footerReserved) {
        doc.addPage({ size: 'A4', margin });
        curY = margin;
      }
    };

    const drawSection = (heading, rows) => {
      ensureSpace(40);
      doc.save();
      doc.roundedRect(margin, curY, usableW, 20, 4).fill('#EEF2FF');
      doc.fillColor('#3730A3').font('Helvetica-Bold').fontSize(9.5).text(heading, margin + 10, curY + 5, { width: usableW - 20 });
      doc.restore();
      curY += 24;

      const labelW = 165;
      const valW = usableW - labelW;

      rows.forEach(([label, val], idx) => {
        const valText = String(val ?? 'N/A');
        doc.font('Helvetica').fontSize(8.5);
        const h = Math.max(18, doc.heightOfString(valText, { width: valW - 14 }) + 8);
        ensureSpace(h);

        doc.save();
        if (idx % 2 === 1) {
          doc.rect(margin, curY, usableW, h).fill('#F8FAFC');
        }
        doc.rect(margin, curY, usableW, h).lineWidth(0.4).strokeColor('#E2E8F0').stroke();
        doc.moveTo(margin + labelW, curY).lineTo(margin + labelW, curY + h).lineWidth(0.4).strokeColor('#E2E8F0').stroke();
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8.5).text(label, margin + 8, curY + 5, { width: labelW - 14 });
        doc.fillColor('#0F172A').font('Helvetica').fontSize(8.5).text(valText, margin + labelW + 8, curY + 5, { width: valW - 14 });
        doc.restore();
        curY += h;
      });
      curY += 10;
    };

    drawSection('1. General & Material Details', [
      ['Barcode Serial ID', bc.barcode],
      ['Material Name', bc.materialName || 'N/A'],
      ['Status', String(bc.status || 'Active').toUpperCase()],
      ['Price (Valuation)', `Rs. ${price.toLocaleString('en-IN')}`],
      ['Transaction ID (RDC)', bc.transactionId || 'N/A'],
      ['Initial Challan Date', formatDate(bc.createdAt)],
      ['Purpose', bc.purpose || bc.transaction?.purpose || 'N/A'],
      ['Customer Name', customerName],
      ['Printer Details', printerDisplay],
    ]);

    drawSection('2. Parties & Custody Details', [
      ['Requester / Sender', formatUser(bc.transaction?.requester)],
      ['Team Lead', formatUser(bc.transaction?.teamLead)],
      ['Management Approver', formatUser(bc.transaction?.managementApprover)],
      ['Current Owner', currentOwnerDisplay],
      ['Current Department', deptName],
    ]);

    const convRows = [
      ['Tally Dispatch Voucher', tallyDispatchVoucher],
      ['Conversion Type', conversionType],
      ...(allowInvoice && invoiceNumber ? [['Invoice Number', invoiceNumber]] : []),
      ['Conversion / Return Voucher', conversionVoucher],
      ['Approved / Closed By', approvedBy],
      ['Closed / Returned Date', closedDate],
    ];
    drawSection('3. Conversion & Tally Voucher Details', convRows);

    if (historyRows.length > 0) {
      ensureSpace(46);
      doc.save();
      doc.roundedRect(margin, curY, usableW, 20, 4).fill('#EEF2FF');
      doc.fillColor('#3730A3').font('Helvetica-Bold').fontSize(9.5).text('4. Barcode Lifecycle History', margin + 10, curY + 5, { width: usableW - 20 });
      doc.restore();
      curY += 24;

      const cols = [
        { label: 'Date & Time', w: 108 },
        { label: 'Action', w: 120 },
        { label: 'User', w: 118 },
        { label: 'Remarks', w: usableW - 346 },
      ];

      const drawHistHeader = () => {
        doc.save();
        doc.rect(margin, curY, usableW, 18).fill('#4F46E5');
        let x = margin;
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
        cols.forEach((c) => {
          doc.text(c.label, x + 4, curY + 5, { width: c.w - 8, lineBreak: false });
          x += c.w;
        });
        doc.restore();
        curY += 18;
      };

      drawHistHeader();

      historyRows.forEach((h, idx) => {
        const vals = [h.date, h.action, h.user, h.remarks];
        doc.font('Helvetica').fontSize(7.5);
        let rowH = 16;
        vals.forEach((v, i) => {
          const ch = doc.heightOfString(String(v || '—'), { width: cols[i].w - 8 });
          if (ch + 6 > rowH) rowH = Math.min(48, ch + 6);
        });
        if (curY + rowH > pageH - margin - footerReserved) {
          doc.addPage({ size: 'A4', margin });
          curY = margin;
          drawHistHeader();
        }
        doc.save();
        if (idx % 2 === 1) doc.rect(margin, curY, usableW, rowH).fill('#F8FAFC');
        doc.rect(margin, curY, usableW, rowH).lineWidth(0.4).strokeColor('#E2E8F0').stroke();
        let x = margin;
        doc.fillColor('#1E293B').font('Helvetica').fontSize(7.5);
        vals.forEach((v, i) => {
          if (i > 0) doc.moveTo(x, curY).lineTo(x, curY + rowH).lineWidth(0.3).strokeColor('#E2E8F0').stroke();
          doc.text(String(v || '—'), x + 4, curY + 3.5, { width: cols[i].w - 8, height: rowH - 5, ellipsis: true });
          x += cols[i].w;
        });
        doc.restore();
        curY += rowH;
      });
    }

    // Stamp page numbers
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.save();
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(7.5).text(
        `${companyName} — Barcode ${bc.barcode}`,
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
    console.error('Export barcode to pdf error:', error);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Failed to export barcode to PDF.', error: error.message });
    }
  }
};
