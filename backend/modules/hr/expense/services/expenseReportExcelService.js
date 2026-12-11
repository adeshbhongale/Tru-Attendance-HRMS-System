const ExcelJS = require('exceljs');

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const WHOLE_INR_FMT = '#,##0;-#,##0;0';

const roundRupee = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num + 0.5 + 1e-9);
};

/** Format date cleanly as readable IST text (e.g. "11 Dec 2026") so Excel never shows "###". */
function formatReadableDate(value) {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    const s = String(value).trim();
    return s || '—';
  }
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

/**
 * Build a styled Expense Claims Report Excel workbook (.xlsx) matching the Petty Cash Excel UI:
 *  - Row 1: Deep Indigo merged title banner
 *  - Row 2: Soft Slate subtitle with IST export timestamp & claim count
 *  - Row 4: Styled KPI summary strip (Total Claimed, Allowed, Excess, Paid)
 *  - Row 6: Indigo table header (frozen pane, auto-filter, generous column widths)
 *  - Row 7+: Alternating zebra rows with readable dates (never "###"), colored status, and whole-rupee figures
 *  - Bottom Row: Light Indigo TOTAL row with live Excel SUM() formulas
 */
async function buildExpenseReportWorkbook({ companyName = '', rows = [] } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trucode ERP';
  wb.created = new Date();
  wb.calcProperties = { fullCalcOnLoad: true };

  const ws = wb.addWorksheet('Expense Claims Report', {
    views: [{ state: 'frozen', ySplit: 6 }],
  });

  const TOTAL_COLS = 18;
  const LAST_COL = 'R';

  // Row 1: Deep Indigo Title Banner (matches Petty Cash Excel UI)
  ws.mergeCells(`A1:${LAST_COL}1`);
  const titleCell = ws.getCell('A1');
  titleCell.value = companyName ? `${companyName} — Expense Claims Report` : 'Expense Claims Report';
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  // Row 2: Subtitle / Generated Timestamp
  ws.mergeCells(`A2:${LAST_COL}2`);
  const subCell = ws.getCell('A2');
  const exportedOn = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  subCell.value = `Generated on: ${exportedOn}   |   Total Claims: ${rows.length}`;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  ws.getRow(3).height = 8;

  // Pre-compute KPI totals
  let sumClaimed = 0;
  let sumAllowed = 0;
  let sumExcess = 0;
  let sumPaid = 0;
  let sumLodging = 0;
  let sumFood = 0;
  let sumTravel = 0;
  let sumLocal = 0;
  let sumOther = 0;

  const prepared = rows.map((c) => {
    const claimed = roundRupee(c.claimedAmount ?? 0);
    const allowed = roundRupee(c.allowedAmount ?? 0);
    const excess = roundRupee(c.excessAmount ?? 0);
    const paid = String(c.status || '').toUpperCase() === 'PAID' ? roundRupee(c.paidAmount ?? 0) : 0;
    const lodging = roundRupee(c.lodging ?? 0);
    const food = roundRupee(c.food ?? 0);
    const travel = roundRupee(c.travel ?? 0);
    const local = roundRupee(c.local ?? 0);
    const other = roundRupee(c.other ?? 0);

    sumClaimed += claimed;
    sumAllowed += allowed;
    sumExcess += excess;
    sumPaid += paid;
    sumLodging += lodging;
    sumFood += food;
    sumTravel += travel;
    sumLocal += local;
    sumOther += other;

    return {
      claimNumber: c.claimNumber || '—',
      employee: c.employeeName ? `${c.employeeName}${c.employeeCode ? ` (${c.employeeCode})` : ''}` : '—',
      customer: c.customerName || '—',
      city: c.city || c.workLocation || '—',
      expenseType: c.expenseType || '—',
      expenseDate: formatReadableDate(c.expenseDate),
      submittedAt: formatReadableDate(c.submittedAt),
      claimed,
      allowed,
      excess,
      paid,
      statusRaw: String(c.status || '').toUpperCase(),
      statusLabel: c.statusLabel || c.status || '—',
      lodging,
      food,
      travel,
      local,
      other,
    };
  });

  // Row 4: KPI Summary Strip (matches Petty Cash Excel UI)
  const kpiRow = ws.getRow(4);
  kpiRow.height = 23;
  const kpiPairs = [
    ['Total Claimed (₹)', sumClaimed, 'FF0F172A'],
    ['Total Allowed (₹)', sumAllowed, 'FF1D4ED8'],
    ['Total Excess (₹)', sumExcess, 'FFB45309'],
    ['Total Paid (₹)', sumPaid, 'FF047857'],
  ];
  kpiPairs.forEach(([label, val, valColor], idx) => {
    const startCol = idx * 3 + 1;
    ws.mergeCells(4, startCol, 4, startCol + 1);
    const lblCell = kpiRow.getCell(startCol);
    lblCell.value = label;
    lblCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
    lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    lblCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    lblCell.border = THIN_BORDER;
    kpiRow.getCell(startCol + 1).border = THIN_BORDER;

    const vCell = kpiRow.getCell(startCol + 2);
    vCell.value = val;
    vCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: valColor } };
    vCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    vCell.alignment = { vertical: 'middle', horizontal: 'right' };
    vCell.numFmt = WHOLE_INR_FMT;
    vCell.border = THIN_BORDER;
  });

  ws.getRow(5).height = 8;

  // Row 6: Styled Indigo Table Headers
  const headers = [
    'Sr No',
    'Claim ID',
    'Employee',
    'Customer',
    'City',
    'Expense Type',
    'Expense Date',
    'Submitted Date',
    'Claimed (₹)',
    'Allowed (₹)',
    'Excess (₹)',
    'Paid Amount (₹)',
    'Status',
    'Lodging (₹)',
    'Food (₹)',
    'Travel (₹)',
    'Local (₹)',
    'Other (₹)',
  ];
  const AMOUNT_COLS = new Set([9, 10, 11, 12, 14, 15, 16, 17, 18]);
  const CENTER_COLS = new Set([1, 7, 8, 13]);

  const headerRow = ws.getRow(6);
  headerRow.values = headers;
  headerRow.height = 25;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4338CA' } };
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: CENTER_COLS.has(colNumber) ? 'center' : (AMOUNT_COLS.has(colNumber) ? 'right' : 'left'),
      wrapText: true,
    };
  });

  // Row 7+: Data Rows with alternating zebra fill & spacing
  const firstDataRow = 7;
  prepared.forEach((r, idx) => {
    const rowNum = firstDataRow + idx;
    const row = ws.getRow(rowNum);
    row.values = [
      idx + 1,
      r.claimNumber,
      r.employee,
      r.customer,
      r.city,
      r.expenseType,
      r.expenseDate,
      r.submittedAt,
      r.claimed,
      r.allowed,
      r.excess,
      r.paid,
      r.statusLabel,
      r.lodging,
      r.food,
      r.travel,
      r.local,
      r.other,
    ];
    row.height = 21;
    const zebra = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    const isPaid = r.statusRaw === 'PAID' || r.statusRaw === 'DISBURSED' || r.statusRaw === 'SETTLED';
    const isRejected = r.statusRaw.includes('REJECTED');

    row.eachCell((cell, colNumber) => {
      let textColor = 'FF0F172A';
      if (colNumber === 11 && r.excess > 0) textColor = 'FFB45309';
      else if (colNumber === 12 && r.paid > 0) textColor = 'FF047857';
      else if (colNumber === 13) {
        textColor = isPaid ? 'FF047857' : (isRejected ? 'FFBE123C' : 'FFB45309');
      }

      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: colNumber === 2 || colNumber === 3 || colNumber === 12 || colNumber === 13,
        color: { argb: textColor },
      };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: CENTER_COLS.has(colNumber) ? 'center' : (AMOUNT_COLS.has(colNumber) ? 'right' : 'left'),
      };
      if (AMOUNT_COLS.has(colNumber)) {
        cell.numFmt = WHOLE_INR_FMT;
      }
    });
  });

  // Total Row (Light Indigo fill + live SUM formulas)
  const lastDataRow = firstDataRow + prepared.length - 1;
  const totalRowNum = prepared.length > 0 ? lastDataRow + 1 : firstDataRow;
  const totalRow = ws.getRow(totalRowNum);
  totalRow.height = 24;
  totalRow.getCell(1).value = '';
  totalRow.getCell(2).value = 'TOTAL';
  totalRow.getCell(3).value = `${prepared.length} Claim${prepared.length === 1 ? '' : 's'}`;

  const sumCols = [
    [9, 'I', sumClaimed],
    [10, 'J', sumAllowed],
    [11, 'K', sumExcess],
    [12, 'L', sumPaid],
    [14, 'N', sumLodging],
    [15, 'O', sumFood],
    [16, 'P', sumTravel],
    [17, 'Q', sumLocal],
    [18, 'R', sumOther],
  ];
  for (const [colIdx, colLetter, fallbackVal] of sumCols) {
    totalRow.getCell(colIdx).value = prepared.length > 0
      ? { formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result: fallbackVal }
      : 0;
  }

  for (let c = 1; c <= TOTAL_COLS; c += 1) {
    const cell = totalRow.getCell(c);
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: CENTER_COLS.has(c) ? 'center' : (AMOUNT_COLS.has(c) ? 'right' : 'left'),
    };
    if (AMOUNT_COLS.has(c)) cell.numFmt = WHOLE_INR_FMT;
  }

  // Enable AutoFilter on Header Row
  ws.autoFilter = {
    from: { row: 6, column: 1 },
    to: { row: 6, column: TOTAL_COLS },
  };

  // Generous column widths so dates & amounts NEVER show "###" in Excel
  ws.columns = [
    { width: 8 },   // Sr No
    { width: 22 },  // Claim ID
    { width: 28 },  // Employee
    { width: 26 },  // Customer
    { width: 18 },  // City
    { width: 18 },  // Expense Type
    { width: 18 },  // Expense Date
    { width: 18 },  // Submitted Date
    { width: 15 },  // Claimed
    { width: 15 },  // Allowed
    { width: 14 },  // Excess
    { width: 16 },  // Paid Amount
    { width: 18 },  // Status
    { width: 14 },  // Lodging
    { width: 13 },  // Food
    { width: 13 },  // Travel
    { width: 13 },  // Local
    { width: 13 },  // Other
  ];

  return wb;
}

module.exports = {
  buildExpenseReportWorkbook,
  formatReadableDate,
};
