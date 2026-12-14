const ExcelJS = require('exceljs');

const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fromPaise = (p) => round2((Number(p) || 0) / 100);

/** Convert a JS Date / ISO string to UTC midnight of its IST calendar date so Excel date math produces exact integers. */
function toIstExcelDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}

function diffDays(laterDate, earlierDate) {
  if (!laterDate || !earlierDate) return 0;
  return Math.max(0, Math.round((laterDate.getTime() - earlierDate.getTime()) / DAY_MS));
}

/** Sanitize and deduplicate an Excel worksheet name (max 31 chars, no invalid chars). */
function uniqueSheetName(rawName, usedLower) {
  const cleaned = String(rawName || 'Employee')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '') || 'Employee';
  let base = cleaned.slice(0, 31).trim() || 'Employee';
  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase());
    return base;
  }
  for (let i = 2; i < 1000; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${cleaned.slice(0, 31 - suffix.length).trim()}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `Emp_${Date.now().toString().slice(-6)}`;
  usedLower.add(fallback.toLowerCase());
  return fallback;
}

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const BLACK_THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
};

const AMT_FMT = '#,##0.##;-#,##0.##;0';
const CURRENCY_FMT = '#,##0.00;-#,##0.00;0.00';

/**
 * Extract the best Customer / Description label from an ExpenseClaim document.
 */
function resolveClaimCustomerLabel(claim, fallbackDesc = '') {
  if (!claim) return fallbackDesc || 'Expense Claim';
  const tripCustomer = String(claim.trip?.customerName || '').trim();
  if (tripCustomer) return tripCustomer;

  const itemCustomers = new Set();
  if (Array.isArray(claim.employeeClaims)) {
    for (const ec of claim.employeeClaims) {
      if (Array.isArray(ec?.items)) {
        for (const it of ec.items) {
          const cn = String(it?.customerName || '').trim();
          if (cn) itemCustomers.add(cn);
        }
      }
    }
  }
  if (Array.isArray(claim.entries)) {
    for (const entry of claim.entries) {
      const cn = String(entry?.customerName || '').trim();
      if (cn) itemCustomers.add(cn);
    }
  }
  if (itemCustomers.size > 0) return Array.from(itemCustomers).join(', ');

  const fallback = String(
    claim.trip?.destination
    || claim.trip?.purpose
    || claim.claimNumber
    || claim.claimType
    || fallbackDesc
    || 'Expense Claim'
  ).trim();
  return fallback;
}

/**
 * Build chronological claim-only ledger rows for one employee in the exact image format:
 *   Sr No | Customer | From | To | No of Days | Claim date | Within | Claim amt | Rejection | Approved | Paid Amt | Diff | Pmt Date | Balance
 *
 * Strictly considers claim-linked transactions (`claimId != null`) and excludes all manual adjustments,
 * top-ups, allocations, returns, and other non-claim wallet entries.
 * Groups all PettyCashTransactions belonging to the same claimId into one consolidated claim row.
 */
function buildEmployeeLedgerRows({ transactions = [], claimsById = new Map(), openingBalance = 0 }) {
  const claimOnlyTxns = transactions.filter((t) => Boolean(t && t.claimId));
  const sorted = [...claimOnlyTxns].sort((a, b) => {
    const da = new Date(a.createdAt || 0).getTime();
    const db = new Date(b.createdAt || 0).getTime();
    if (da !== db) return da - db;
    return String(a._id || '').localeCompare(String(b._id || ''));
  });

  // Group claim-linked transactions by claimId so each claim produces one clean row at its first occurrence
  const claimGroups = new Map();
  const orderedEntries = [];

  for (const t of sorted) {
    const cid = String(t.claimId);
    let grp = claimGroups.get(cid);
    if (!grp) {
      grp = {
        claimId: cid,
        claim: claimsById.get(cid) || null,
        txns: [],
        firstCreatedAt: t.createdAt,
      };
      claimGroups.set(cid, grp);
      orderedEntries.push(grp);
    }
    grp.txns.push(t);
  }

  const rows = [];
  let runningBalance = round2(openingBalance);

  for (const entry of orderedEntries) {
    const { claim, txns } = entry;
    let netDebitedPaise = 0;
    let netPaidPaise = 0;
    let lastPayTxnDate = null;

    for (const t of txns) {
      const amt = Number(t.amountPaise) || 0;
      const src = String(t.source || '').toUpperCase();
      if (src === 'CLAIM_PAYMENT') {
        if (t.direction === 'CR') {
          netPaidPaise += amt;
          lastPayTxnDate = t.createdAt || lastPayTxnDate;
        } else {
          netPaidPaise -= amt;
        }
      } else if (t.direction === 'DR') {
        netDebitedPaise += amt;
      } else {
        netDebitedPaise -= amt;
      }
    }

    if (netDebitedPaise < 0) {
      netPaidPaise += -netDebitedPaise;
      netDebitedPaise = 0;
    }
    if (netPaidPaise < 0) {
      netDebitedPaise += -netPaidPaise;
      netPaidPaise = 0;
    }

    const approved = fromPaise(netDebitedPaise);
    const paidAmt = fromPaise(netPaidPaise);
    const rawRequested = claim ? round2(claim.grandRequested || 0) : approved;
    const claimAmt = Math.max(rawRequested, approved);
    const rejection = round2(Math.max(0, claimAmt - approved));
    const diff = round2(approved - paidAmt);
    runningBalance = round2(runningBalance - diff);

    let earliestItemDate = null;
    let latestItemDate = null;
    if (claim && Array.isArray(claim.employeeClaims)) {
      for (const ec of claim.employeeClaims) {
        for (const it of ec?.items || []) {
          if (it?.expenseDate) {
            const dt = new Date(it.expenseDate);
            if (!Number.isNaN(dt.getTime())) {
              if (!earliestItemDate || dt < earliestItemDate) earliestItemDate = dt;
              if (!latestItemDate || dt > latestItemDate) latestItemDate = dt;
            }
          }
        }
      }
    }

    const fromDate = toIstExcelDate(
      claim?.fromDate || claim?.trip?.startDate || claim?.claimDate || earliestItemDate || entry.firstCreatedAt
    );
    const toDate = toIstExcelDate(
      claim?.toDate || claim?.trip?.endDate || claim?.fromDate || claim?.claimDate || latestItemDate || entry.firstCreatedAt
    );
    const claimDate = toIstExcelDate(
      claim?.submittedAt || claim?.createdAt || claim?.claimDate || entry.firstCreatedAt
    );
    const pmtDate = paidAmt > 0
      ? toIstExcelDate(claim?.disbursement?.paymentDate || claim?.disbursedAt || lastPayTxnDate)
      : null;

    rows.push({
      customer: resolveClaimCustomerLabel(claim, txns[0]?.claimNumber || txns[0]?.description || 'Expense Claim'),
      fromDate,
      toDate,
      noOfDays: diffDays(toDate, fromDate),
      claimDate,
      within: diffDays(claimDate, toDate),
      claimAmt: claimAmt > 0 ? claimAmt : null,
      rejection: rejection > 0 ? rejection : null,
      approved,
      paidAmt: paidAmt > 0 ? paidAmt : null,
      diff,
      pmtDate,
      balance: runningBalance,
    });
  }

  return rows;
}

/**
 * Build the Petty Cash Dashboard Excel workbook (.xlsx)
 * Excludes Allocations and Returns columns as requested.
 */
async function buildDashboardWorkbook({ companyName = '', summary = {}, wallets = [] }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trucode ERP';
  wb.created = new Date();

  const ws = wb.addWorksheet('Petty Cash Dashboard', {
    views: [{ state: 'frozen', ySplit: 6 }],
  });

  // Title Row
  ws.mergeCells('A1:H1');
  const titleCell = ws.getCell('A1');
  titleCell.value = companyName ? `${companyName} — Petty Cash Dashboard` : 'Petty Cash Dashboard';
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  // Subtitle / Export timestamp
  ws.mergeCells('A2:H2');
  const subCell = ws.getCell('A2');
  const exportedOn = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  subCell.value = `Generated on: ${exportedOn}   |   Total Employees: ${wallets.length}`;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  // KPI Summary Strip (Row 4)
  const kpiRow = ws.getRow(4);
  kpiRow.values = [
    'Total Base Limit',
    round2(summary?.totalBaseLimit || 0),
    'Net Petty Cash Balance',
    round2(summary?.totalBalance || 0),
    'Positive Balances',
    round2(summary?.totalPositive || 0),
    'Negative Balances',
    round2(summary?.totalNegative || 0),
  ];
  kpiRow.height = 22;
  kpiRow.eachCell((cell, colNumber) => {
    const isLabel = colNumber % 2 === 1;
    cell.font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: isLabel ? 'FF334155' : 'FF0F172A' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isLabel ? 'FFE2E8F0' : 'FFF8FAFC' },
    };
    cell.border = THIN_BORDER;
    cell.alignment = { vertical: 'middle', horizontal: isLabel ? 'left' : 'right' };
    if (!isLabel) cell.numFmt = CURRENCY_FMT;
  });

  // Table Headers (Row 6) — Allocations & Returns columns intentionally omitted
  const headers = [
    'Sr No',
    'Employee Name',
    'Employee ID',
    'Department',
    'Designation',
    'Wallet Status',
    'Base Limit (₹)',
    'Petty Cash Balance (₹)',
  ];
  const headerRow = ws.getRow(6);
  headerRow.values = headers;
  headerRow.height = 24;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4338CA' } };
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: colNumber === 1 || colNumber === 6 ? 'center' : (colNumber >= 7 ? 'right' : 'left'),
    };
  });

  // Wallet rows
  const firstDataRow = 7;
  let totalBaseLimit = 0;
  let totalBalance = 0;

  wallets.forEach((w, idx) => {
    const r = firstDataRow + idx;
    const baseLimit = round2(w.baseLimit ?? fromPaise(w.baseLimitPaise));
    const balance = round2(w.balance ?? fromPaise(w.balancePaise));
    totalBaseLimit = round2(totalBaseLimit + baseLimit);
    totalBalance = round2(totalBalance + balance);

    const row = ws.getRow(r);
    row.values = [
      idx + 1,
      w.employee?.name || '—',
      w.employee?.employeeIdCode || '—',
      w.employee?.department || '—',
      w.employee?.designation || '—',
      w.enabled ? 'ON (Active)' : 'OFF',
      baseLimit,
      balance,
    ];
    row.height = 20;
    const zebra = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    row.eachCell((cell, colNumber) => {
      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: colNumber === 2 || colNumber >= 7,
        color: {
          argb: colNumber === 8 && balance < 0
            ? 'FFBE123C'
            : (colNumber === 6 ? (w.enabled ? 'FF047857' : 'FF64748B') : 'FF0F172A'),
        },
      };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 1 || colNumber === 6 ? 'center' : (colNumber >= 7 ? 'right' : 'left'),
      };
      if (colNumber >= 7) cell.numFmt = CURRENCY_FMT;
    });
  });

  // Total Row
  const lastDataRow = firstDataRow + wallets.length - 1;
  const totalRowNum = wallets.length > 0 ? lastDataRow + 1 : firstDataRow;
  const totalRow = ws.getRow(totalRowNum);
  totalRow.height = 23;
  totalRow.getCell(1).value = '';
  totalRow.getCell(2).value = 'TOTAL';
  totalRow.getCell(3).value = '';
  totalRow.getCell(4).value = '';
  totalRow.getCell(5).value = '';
  totalRow.getCell(6).value = `${wallets.filter((w) => w.enabled).length} ON`;
  totalRow.getCell(7).value = wallets.length > 0
    ? { formula: `SUM(G${firstDataRow}:G${lastDataRow})`, result: totalBaseLimit }
    : 0;
  totalRow.getCell(8).value = wallets.length > 0
    ? { formula: `SUM(H${firstDataRow}:H${lastDataRow})`, result: totalBalance }
    : 0;

  for (let c = 1; c <= 8; c += 1) {
    const cell = totalRow.getCell(c);
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: c === 6 ? 'center' : (c >= 7 ? 'right' : 'left'),
    };
    if (c >= 7) cell.numFmt = CURRENCY_FMT;
  }

  ws.columns = [
    { width: 8 },
    { width: 26 },
    { width: 15 },
    { width: 20 },
    { width: 22 },
    { width: 14 },
    { width: 18 },
    { width: 22 },
  ];

  return wb;
}

/**
 * Build the Employee Ledger Excel workbook (.xlsx) matching the exact uploaded image format:
 * Row 1: Peach merged banner with Employee Name
 * Row 2: Sr No | Customer | From | To | No of Days | Claim date | Within | Claim amt | Rejection | Approved | Paid Amt | Diff | Pmt Date | Balance
 * Row 3+: Chronological ledger rows with live Excel formulas (`Approved = H-I`, `Diff = J-K`, `Balance = Prev - L`).
 *
 * Works for both single-employee export (1 sheet) and all-employees export (1 sheet per employee).
 */
async function buildEmployeeLedgersWorkbook({ employeesData = [] }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trucode ERP';
  wb.created = new Date();
  wb.calcProperties = { fullCalcOnLoad: true };

  const usedSheetNames = new Set();

  if (employeesData.length === 0) {
    const ws = wb.addWorksheet('No Data');
    ws.getCell('A1').value = 'No employee petty cash ledgers found for the selected filter.';
    ws.getColumn(1).width = 55;
    return wb;
  }

  const HEADERS = [
    'Sr No',
    'Customer',
    'From',
    'To',
    'No of Days',
    'Claim date',
    'Within',
    'Claim amt',
    'Rejection',
    'Approved',
    'Paid Amt',
    'Diff',
    'Pmt Date',
    'Balance',
  ];

  for (const empEntry of employeesData) {
    const empName = String(empEntry.employee?.name || 'Employee').trim();
    const empCode = String(empEntry.employee?.employeeIdCode || '').trim();
    const sheetTitle = uniqueSheetName(empName, usedSheetNames);
    const ws = wb.addWorksheet(sheetTitle, {
      views: [{ state: 'frozen', ySplit: 2 }],
    });

    // Row 1: Peach Employee Name Header Bar (exact image style)
    ws.mergeCells('A1:N1');
    const bannerCell = ws.getCell('A1');
    bannerCell.value = empCode ? `${empName} (${empCode})` : empName;
    bannerCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
    bannerCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8CBAD' } };
    bannerCell.alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getRow(1).height = 21;
    for (let c = 1; c <= 14; c += 1) {
      ws.getRow(1).getCell(c).border = BLACK_THIN_BORDER;
    }

    // Row 2: Column Headers
    const headerRow = ws.getRow(2);
    headerRow.values = HEADERS;
    headerRow.height = 20;
    for (let c = 1; c <= 14; c += 1) {
      const cell = headerRow.getCell(c);
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = BLACK_THIN_BORDER;
    }

    const rows = Array.isArray(empEntry.rows) ? empEntry.rows : [];
    const openingBalance = round2(empEntry.openingBalance ?? 0);

    // Row 3: Opening Allocation Balance row (Base Limit, e.g., 5000) so all claim rows calculate from it
    const openingRowNum = 3;
    const openingRow = ws.getRow(openingRowNum);
    openingRow.height = 19;
    openingRow.getCell(2).value = 'Opening Allocation';
    openingRow.getCell(14).value = openingBalance;
    for (let c = 1; c <= 14; c += 1) {
      const cell = openingRow.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: c === 2 || c === 14, color: { argb: 'FF000000' } };
      cell.border = BLACK_THIN_BORDER;
      if (c === 2) {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      } else if (c === 14) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.numFmt = AMT_FMT;
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      }
    }

    const firstRow = 4;

    let sumClaim = 0;
    let sumRejection = 0;
    let sumApproved = 0;
    let sumPaid = 0;
    let sumDiff = 0;
    let closingBalance = openingBalance;

    rows.forEach((item, idx) => {
      const r = firstRow + idx;
      const row = ws.getRow(r);
      row.height = 19;

      sumClaim = round2(sumClaim + (item.claimAmt || 0));
      sumRejection = round2(sumRejection + (item.rejection || 0));
      sumApproved = round2(sumApproved + (item.approved || 0));
      sumPaid = round2(sumPaid + (item.paidAmt || 0));
      sumDiff = round2(sumDiff + (item.diff || 0));
      closingBalance = round2(item.balance ?? closingBalance);

      // A: Sr No
      row.getCell(1).value = idx + 1;
      // B: Customer
      row.getCell(2).value = item.customer || '';
      // C: From
      row.getCell(3).value = item.fromDate || null;
      // D: To
      row.getCell(4).value = item.toDate || null;
      // E: No of Days = To - From
      row.getCell(5).value = {
        formula: `IF(AND(ISNUMBER(C${r}),ISNUMBER(D${r})),MAX(0,D${r}-C${r}),0)`,
        result: item.noOfDays || 0,
      };
      // F: Claim date
      row.getCell(6).value = item.claimDate || null;
      // G: Within = Claim date - To
      row.getCell(7).value = {
        formula: `IF(AND(ISNUMBER(F${r}),ISNUMBER(D${r})),MAX(0,F${r}-D${r}),0)`,
        result: item.within || 0,
      };
      // H: Claim amt
      row.getCell(8).value = item.claimAmt !== null && item.claimAmt !== undefined ? item.claimAmt : null;
      // I: Rejection
      row.getCell(9).value = item.rejection !== null && item.rejection !== undefined ? item.rejection : null;
      // J: Approved = Claim amt - Rejection
      row.getCell(10).value = {
        formula: `H${r}-I${r}`,
        result: item.approved || 0,
      };
      // K: Paid Amt
      row.getCell(11).value = item.paidAmt !== null && item.paidAmt !== undefined ? item.paidAmt : null;
      // L: Diff = Approved - Paid Amt
      row.getCell(12).value = {
        formula: `J${r}-K${r}`,
        result: item.diff || 0,
      };
      // M: Pmt Date
      row.getCell(13).value = item.pmtDate || null;
      // N: Balance = Previous Balance - Diff (Row 4 subtracts from Opening Allocation N3)
      row.getCell(14).value = { formula: `N${r - 1}-L${r}`, result: closingBalance };

      for (let c = 1; c <= 14; c += 1) {
        const cell = row.getCell(c);
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF000000' } };
        cell.border = BLACK_THIN_BORDER;
        if (c === 1) {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        } else if (c === 2) {
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
        } else if (c === 3 || c === 4) {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = 'dd mmmm yyyy';
        } else if (c === 6) {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = 'dd-mm-yyyy';
        } else if (c === 13) {
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
          cell.numFmt = 'd.m.yy';
        } else if (c === 5 || c === 7) {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = '0';
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
          cell.numFmt = AMT_FMT;
        }
      }
    });

    // Total Row at bottom
    const totalRowNum = rows.length > 0 ? firstRow + rows.length : firstRow;
    const totalRow = ws.getRow(totalRowNum);
    totalRow.height = 20;
    const lastDataRow = firstRow + rows.length - 1;

    totalRow.getCell(1).value = '';
    totalRow.getCell(2).value = rows.length > 0 ? 'Total' : 'No claim entries yet';
    totalRow.getCell(8).value = rows.length > 0 ? { formula: `SUM(H${firstRow}:H${lastDataRow})`, result: sumClaim } : 0;
    totalRow.getCell(9).value = rows.length > 0 ? { formula: `SUM(I${firstRow}:I${lastDataRow})`, result: sumRejection } : 0;
    totalRow.getCell(10).value = rows.length > 0 ? { formula: `SUM(J${firstRow}:J${lastDataRow})`, result: sumApproved } : 0;
    totalRow.getCell(11).value = rows.length > 0 ? { formula: `SUM(K${firstRow}:K${lastDataRow})`, result: sumPaid } : 0;
    totalRow.getCell(12).value = rows.length > 0 ? { formula: `SUM(L${firstRow}:L${lastDataRow})`, result: sumDiff } : 0;
    totalRow.getCell(14).value = rows.length > 0
      ? { formula: `N${lastDataRow}`, result: closingBalance }
      : { formula: `N${openingRowNum}`, result: openingBalance };

    for (let c = 1; c <= 14; c += 1) {
      const cell = totalRow.getCell(c);
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF000000' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE4D6' } };
      cell.border = BLACK_THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: c === 2 ? 'left' : 'right' };
      if (c >= 8 && c !== 13) cell.numFmt = AMT_FMT;
    }

    ws.columns = [
      { width: 7 },  // Sr No
      { width: 28 }, // Customer
      { width: 17 }, // From
      { width: 17 }, // To
      { width: 11 }, // No of Days
      { width: 13 }, // Claim date
      { width: 9 },  // Within
      { width: 12 }, // Claim amt
      { width: 11 }, // Rejection
      { width: 12 }, // Approved
      { width: 12 }, // Paid Amt
      { width: 11 }, // Diff
      { width: 12 }, // Pmt Date
      { width: 13 }, // Balance
    ];
  }

  return wb;
}

module.exports = {
  buildDashboardWorkbook,
  buildEmployeeLedgersWorkbook,
  buildEmployeeLedgerRows,
  toIstExcelDate,
  uniqueSheetName,
};
