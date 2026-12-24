const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const { formatDateDDMMYYYY } = require('./calendarService');

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const MONTH_FULL = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
];

const COMPANY_HEADER_INFO = {
  name: 'TRUCODE CODING SYSTEMS LIMITED',
  addressLines: [
    {
      text: 'Reg. Off: 367/9, \u201CMallhar Heights\u201D, Ambai Defence Colony, Near CSIBER Chowk, Opp. NCC Bhawan, E, Kolhapur \u2013',
      baseline: 70.5,
      targetRight: 392.2,
    },
    {
      text: '416 008  |  +91 9730 84 9595',
      baseline: 85.6,
      targetRight: 132.4,
    },
    {
      text: 'Corp. Off.: Crystal Plaza Premises Co-op Soc, 103 1st Floor, B Wing, Link Road, Opp. Infinity Mall, Andheri (W), Mumbai',
      baseline: 100.7,
      targetRight: 415.5,
    },
    {
      text: 'CIN: U26204PN2024PLC231955  |  PAN: AALCT0772E  |  GSTN: 27AALCT0772E1Z9',
      baseline: 115.9,
      targetRight: 295.8,
    },
    {
      text: 'E-mail: trucodehr@gmail.com',
      baseline: 131.0,
      targetRight: 114.9,
    },
  ],
  regOff:
    '367/9, "Mallhar Heights", Ambai Defence Colony, Near CSIBER Chowk, Opp. NCC Bhawan, E, Kolhapur - 416 008',
  phone: '+91 9730 84 9595',
  corpOff:
    'Crystal Plaza Premises Co-op Soc, 103 1st Floor, B Wing, Link Road, Opp. Infinity Mall, Andheri (W), Mumbai',
  cin: 'U26204PN2024PLC231955',
  pan: 'AALCT0772E',
  gstn: '27AALCT0772E1Z9',
  email: 'trucodehr@gmail.com',
};

const LOGO_PATH = path.resolve(__dirname, '../../../../assets/trucode-logo.jpg');
const SIGNATURE_STAMP_PATH = path.resolve(__dirname, '../../../../assets/hr-signature-stamp.png');
const FONT_CARLITO_PATH = path.resolve(__dirname, '../../../../assets/fonts/Carlito-Regular.ttf');
const FONT_CARLITO_BOLD_PATH = path.resolve(__dirname, '../../../../assets/fonts/Carlito-Bold.ttf');
const FONT_CALADEA_BOLD_PATH = path.resolve(__dirname, '../../../../assets/fonts/Caladea-Bold.ttf');
const FONT_LIBERATION_PATH = path.resolve(__dirname, '../../../../assets/fonts/LiberationSans-Regular.ttf');
const FONT_LIBERATION_BOLD_PATH = path.resolve(__dirname, '../../../../assets/fonts/LiberationSans-Bold.ttf');
const FONT_LIBERATION_NARROW_PATH = path.resolve(
  __dirname,
  '../../../../assets/fonts/LiberationSansNarrow-Regular.ttf'
);

const NO_LIGA = { liga: false, clig: false, dlig: false };

function registerPayslipFonts(doc) {
  const fonts = {
    calibri: 'Helvetica',
    calibriBold: 'Helvetica-Bold',
    cambriaBold: 'Helvetica-Bold',
    arial: 'Helvetica',
    arialBold: 'Helvetica-Bold',
    arialNarrow: 'Helvetica',
  };

  try {
    if (fs.existsSync(FONT_CARLITO_PATH)) {
      doc.registerFont('Carlito', FONT_CARLITO_PATH);
      fonts.calibri = 'Carlito';
    }
    if (fs.existsSync(FONT_CARLITO_BOLD_PATH)) {
      doc.registerFont('CarlitoBold', FONT_CARLITO_BOLD_PATH);
      fonts.calibriBold = 'CarlitoBold';
    }
    if (fs.existsSync(FONT_CALADEA_BOLD_PATH)) {
      doc.registerFont('CaladeaBold', FONT_CALADEA_BOLD_PATH);
      fonts.cambriaBold = 'CaladeaBold';
    }
    if (fs.existsSync(FONT_LIBERATION_PATH)) {
      doc.registerFont('LiberationSans', FONT_LIBERATION_PATH);
      fonts.arial = 'LiberationSans';
    }
    if (fs.existsSync(FONT_LIBERATION_BOLD_PATH)) {
      doc.registerFont('LiberationSansBold', FONT_LIBERATION_BOLD_PATH);
      fonts.arialBold = 'LiberationSansBold';
    }
    if (fs.existsSync(FONT_LIBERATION_NARROW_PATH)) {
      doc.registerFont('LiberationSansNarrow', FONT_LIBERATION_NARROW_PATH);
      fonts.arialNarrow = 'LiberationSansNarrow';
    }
  } catch {
    // Fallback to built-in Helvetica if font registration fails
  }

  return fonts;
}

function numberToWordsBelow1000(n) {
  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const parts = [];
  const hundred = Math.floor(n / 100);
  const rem = n % 100;
  if (hundred > 0) {
    parts.push(`${ones[hundred]} Hundred`);
  }
  if (rem > 0) {
    if (parts.length > 0) parts.push('and');
    if (rem < 20) {
      parts.push(ones[rem]);
    } else {
      const t = Math.floor(rem / 10);
      const o = rem % 10;
      parts.push(o > 0 ? `${tens[t]} ${ones[o]}` : tens[t]);
    }
  }
  return parts.join(' ');
}

/**
 * Convert an integer rupee amount to Indian English words (Crore, Lakh, Thousand, Hundred).
 */
function numberToIndianWords(amount) {
  const num = Math.round(Number(amount) || 0);
  if (num === 0) return 'Zero Rupees Only';

  const prefix = num < 0 ? 'Minus ' : '';
  let n = Math.abs(num);

  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  const rest = n;

  const segments = [];
  if (crore > 0) segments.push(`${numberToWordsBelow1000(crore)} Crore`);
  if (lakh > 0) segments.push(`${numberToWordsBelow1000(lakh)} Lakh`);
  if (thousand > 0) segments.push(`${numberToWordsBelow1000(thousand)} Thousand`);
  if (rest > 0) {
    if (segments.length > 0 && rest < 100) segments.push('and');
    segments.push(numberToWordsBelow1000(rest));
  }

  return `${prefix}${segments.join(' ')} Rupees Only`;
}

function formatPeriodLabel(month, year) {
  const mIdx = Math.max(0, Math.min(11, Number(month) - 1));
  const yy = String(year || '').slice(-2).padStart(2, '0');
  return `${MONTH_SHORT[mIdx]}-${yy}`;
}

function formatFullPeriodTitle(month, year) {
  const mIdx = Math.max(0, Math.min(11, Number(month) - 1));
  return `SALARY SLIP FOR ${MONTH_FULL[mIdx]} ${year}`;
}

/**
 * Compute human-readable service period ("X Years Y Months Z Days")
 * from dateOfJoining to the last day of the payslip's (month, year).
 */
function computeServicePeriod(dateOfJoining, month, year) {
  if (!dateOfJoining) return '-';
  const doj = dateOfJoining instanceof Date ? dateOfJoining : new Date(dateOfJoining);
  if (Number.isNaN(doj.getTime())) return '-';

  const istDoj = new Date(doj.getTime() + 5.5 * 60 * 60 * 1000);
  const startY = istDoj.getUTCFullYear();
  const startM = istDoj.getUTCMonth() + 1;
  const startD = istDoj.getUTCDate();

  const endY = Number(year);
  const endM = Number(month);
  const endD = new Date(Date.UTC(endY, endM, 0)).getUTCDate();

  if (
    endY < startY ||
    (endY === startY && endM < startM) ||
    (endY === startY && endM === startM && endD < startD)
  ) {
    return '-';
  }

  let years = endY - startY;
  let months = endM - startM;
  let days = endD - startD;

  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(Date.UTC(endY, endM - 1, 0)).getUTCDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }

  return `${years} Years ${months} Months ${days} Days`;
}

function formatEmployeeNameWithPrefix(name, gender) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  if (/^(mr\.?|ms\.?|mrs\.?|miss|dr\.?)\s+/i.test(clean)) return clean;
  const g = String(gender || '').trim().toLowerCase();
  if (g === 'female') return `Ms. ${clean}`;
  if (g === 'male') return `Mr. ${clean}`;
  return clean;
}

/**
 * Build the normalized payslip data object from Company + calculated Payroll row.
 */
function buildPayslipData({ company, row, month, year }) {
  const rawCompanyName = String(
    company?.legalName || company?.companyName || company?.name || COMPANY_HEADER_INFO.name
  )
    .trim()
    .toUpperCase();
  const companyName = rawCompanyName.includes('TRUCODE CODING SYSTEMS')
    ? COMPANY_HEADER_INFO.name
    : rawCompanyName;

  const grossSalary = Math.round(Number(row.grossSalary ?? row.basicPay) || 0);
  const basicSalary = Math.round(Number(row.basicSalary ?? row.basicDA) || 0);
  const da = Math.round(Number(row.da) || 0);
  const hra = Math.round(Number(row.hra) || 0);
  const washingAllowance = Math.round(Number(row.washingAllowance) || 0);
  const otherAllowance = Math.round(Number(row.otherAllowance) || 0);
  const incentiveVal = Math.round(Number(row.incentive) || 0);
  const earningsTotal = Math.round(Number(row.total) || 0) + incentiveVal;

  const isPermanent =
    String(row.employmentStatus || '').trim().toLowerCase() === 'permanent';

  const leavesDeduction =
    Math.round(Number(row.leaveDeduction) || 0) + Math.round(Number(row.halfDayDeduction) || 0);
  const lateMarksDeduction = Math.round(Number(row.lateDeduction) || 0);
  const breakDeduction = Math.round(Number(row.breakDeduction) || 0);
  const epfContribution = Math.round(Number(row.pf) || 0);
  const esicContribution = Math.round(Number(row.esic) || 0);
  const ptPaid = Math.round(Number(row.pt) || 0);
  const otherDeductionVal = Math.round(Number(row.otherDeduction) || 0);
  const loanVal = Math.round(Number(row.loan) || 0);
  const advanceVal = Math.round(Number(row.advance) || 0);
  const retentionVal = isPermanent ? 0 : Math.round(Number(row.retention) || 0);

  // Build visible Earning rows (Gross Salary is always shown; components shown only when > 0)
  const earningItems = [{ label: 'Gross Salary', amount: grossSalary }];
  if (basicSalary > 0) earningItems.push({ label: 'Basic Salary', amount: basicSalary });
  if (da > 0) earningItems.push({ label: 'DA', amount: da });
  if (hra > 0) earningItems.push({ label: 'HRA', amount: hra });
  if (washingAllowance > 0) earningItems.push({ label: 'Washing Allowance', amount: washingAllowance });
  if (otherAllowance > 0) earningItems.push({ label: 'Other Allowance', amount: otherAllowance });
  if (incentiveVal > 0) earningItems.push({ label: 'Incentive', amount: incentiveVal });

  // Build visible Deduction rows (only shown when > 0)
  const deductionItems = [];
  if (epfContribution > 0) deductionItems.push({ label: 'EPF Contribution', amount: epfContribution });
  if (esicContribution > 0) deductionItems.push({ label: 'ESIC Contribution', amount: esicContribution });
  if (ptPaid > 0) deductionItems.push({ label: 'PT Paid', amount: ptPaid });
  if (leavesDeduction > 0) deductionItems.push({ label: 'Leaves', amount: leavesDeduction });
  if (lateMarksDeduction > 0) deductionItems.push({ label: 'Late Marks', amount: lateMarksDeduction });
  if (breakDeduction > 0) deductionItems.push({ label: 'Break Deduction', amount: breakDeduction });
  if (loanVal > 0) deductionItems.push({ label: 'Other Deduction (Loan)', amount: loanVal });
  if (advanceVal > 0) deductionItems.push({ label: 'Other Deduction (Advance)', amount: advanceVal });
  if (otherDeductionVal > 0) deductionItems.push({ label: 'Other Deduction', amount: otherDeductionVal });
  if (retentionVal > 0) deductionItems.push({ label: 'Retention', amount: retentionVal });

  const deductionsTotal = deductionItems.reduce((sum, item) => sum + item.amount, 0);

  const netPayableSalary = earningsTotal - deductionsTotal;
  const employerEpfContribution = epfContribution;
  const grossEarnings = netPayableSalary + employerEpfContribution;

  const monthDays = Math.round(Number(row.daysOfMonth) || 0);
  const sundays = Math.round(Number(row.sunday) || 0);
  const baseLeaves = row.leavesOverridden
    ? Number(row.leaves) || 0
    : Number(row.leavesComputedExact ?? row.leaves) || 0;
  const halfDayUnits = (Number(row.totalHalfDays) || 0) * 0.5;
  const leavesVal = Math.round((baseLeaves + halfDayUnits) * 100) / 100;
  const actualWorkingDays = Math.max(0, Math.round((monthDays - sundays - leavesVal) * 100) / 100);

  return {
    companyName,
    companyHeader: {
      ...COMPANY_HEADER_INFO,
      name: companyName,
      pan: company?.panNumber || COMPANY_HEADER_INFO.pan,
      gstn: company?.gstNumber || COMPANY_HEADER_INFO.gstn,
    },
    title: formatFullPeriodTitle(month, year),
    periodLabel: formatPeriodLabel(month, year),
    month: Number(month),
    year: Number(year),
    isPermanent,
    employee: {
      employeeId: row.employeeId || '',
      name: formatEmployeeNameWithPrefix(row.name, row.gender),
      designation: row.designation || '',
      department: row.department || '',
      dateOfJoining: row.dateOfJoining ? formatDateDDMMYYYY(row.dateOfJoining) : '',
      uan: row.uan ? String(row.uan).trim() : '-',
      esicNo: row.esicNo ? String(row.esicNo).trim() : '-',
      panNo: row.panNo ? String(row.panNo).trim() : '-',
      servicePeriod: computeServicePeriod(row.dateOfJoining, month, year),
    },
    earnings: {
      grossSalary,
      basicSalary,
      da,
      hra,
      washingAllowance,
      otherAllowance,
      incentive: incentiveVal,
      items: earningItems,
      total: earningsTotal,
    },
    deductions: {
      epfContribution,
      esicContribution,
      ptPaid,
      leaves: leavesDeduction,
      lateMarks: lateMarksDeduction,
      breakDeduction,
      items: deductionItems,
      total: deductionsTotal,
    },
    summary: {
      netPayableSalary,
      employerEpfContribution,
      grossEarnings,
    },
    working: {
      month: formatPeriodLabel(month, year),
      monthDays,
      sundays,
      leaves: leavesVal,
      actualWorkingDays,
      payPerDay: Math.round(Number(row.payPerDay) || 0),
      lateMarks: Math.round(Number(row.lateCounts?.flatDays) || 0),
    },
    inWords: numberToIndianWords(netPayableSalary),
  };
}

/**
 * Draw one US Letter (612 x 792 pt) payslip page matching the approved TruCode design.
 */
function drawPayslipPage(doc, data, fonts = {}) {
  const fCalibri = fonts.calibri || 'Helvetica';
  const fCalibriBold = fonts.calibriBold || 'Helvetica-Bold';
  const fCambriaBold = fonts.cambriaBold || 'Helvetica-Bold';
  const fArial = fonts.arial || 'Helvetica';
  const fArialBold = fonts.arialBold || 'Helvetica-Bold';
  const fArialNarrow = fonts.arialNarrow || 'Helvetica';

  const X0 = 15.4;
  const X1 = 577.9;
  const totalW = X1 - X0; // 562.5
  const NAVY = '#1F3A5F';
  const BLUE = '#2E5597';
  const LABEL_FILL = '#EAF0F8';
  const TOTAL_FILL = '#D9E2F3';
  const GRID = '#BFBFBF';
  const TEXT = '#000000';
  const ADDR_TEXT = '#1A1A1A';

  // Helper: position PDFKit text at an exact baseline y (pts from top of page)
  const textYForBaseline = (baseline, fontSize) => {
    const ascender = doc._font && doc._font.ascender ? doc._font.ascender : 750;
    return baseline - (ascender / 1000) * fontSize;
  };

  const drawTextBaseline = (str, x, baseline, fontName, fontSize, color, opts = {}) => {
    doc.font(fontName).fontSize(fontSize).fillColor(color);
    const ty = textYForBaseline(baseline, fontSize);
    doc.text(String(str ?? ''), x, ty, { lineBreak: false, features: NO_LIGA, ...opts });
  };

  // Helper: draw mixed-font text (e.g. "Pay Per Day (₹)" or "Amount (₹)") with CalibriBold for ₹
  const drawTextWithRupee = (prefix, suffix, x, baseline, mainFont, fontSize, color, { align = 'left', boxWidth = 0 } = {}) => {
    const rupee = '\u20B9';
    doc.font(mainFont).fontSize(fontSize);
    const wPrefix = doc.widthOfString(prefix, { features: NO_LIGA });
    const wSuffix = doc.widthOfString(suffix, { features: NO_LIGA });
    doc.font(fCalibriBold).fontSize(fontSize);
    const wRupee = doc.widthOfString(rupee, { features: NO_LIGA });
    const totalTxtW = wPrefix + wRupee + wSuffix;

    let startX = x;
    if (align === 'center' && boxWidth > 0) {
      startX = x + (boxWidth - totalTxtW) / 2;
    } else if (align === 'right' && boxWidth > 0) {
      startX = x + boxWidth - totalTxtW;
    }

    drawTextBaseline(prefix, startX, baseline, mainFont, fontSize, color);
    drawTextBaseline(rupee, startX + wPrefix, baseline, fCalibriBold, fontSize, color);
    if (suffix) {
      drawTextBaseline(suffix, startX + wPrefix + wRupee, baseline, mainFont, fontSize, color);
    }
  };

  // --- 1. HEADER ---
  // Draw logo BEFORE address text with explicit width and height (intentional stretch matching reference)
  if (fs.existsSync(LOGO_PATH)) {
    try {
      doc.image(LOGO_PATH, 421.3, 33.0, {
        width: 153.7,
        height: 102.1,
      });
    } catch {
      // Ignore image decoding issues
    }
  }

  const hdr = data.companyHeader || COMPANY_HEADER_INFO;
  drawTextBaseline(hdr.name, 18.1, 54.8, fCambriaBold, 18, NAVY);

  const addrStartX = 16.44;
  const addrLines = COMPANY_HEADER_INFO.addressLines;
  addrLines.forEach(({ text, baseline, targetRight }) => {
    doc.font(fArialNarrow).fontSize(8.8);
    const naturalWidth = doc.widthOfString(text, { features: NO_LIGA });
    const charSpacing = text.length > 1 ? (targetRight - addrStartX - naturalWidth) / (text.length - 1) : 0;
    const ty = textYForBaseline(baseline, 8.8);
    doc
      .save()
      .fillColor(ADDR_TEXT)
      .strokeColor(ADDR_TEXT)
      .lineWidth(0.12)
      .text(text, addrStartX, ty, {
        lineBreak: false,
        characterSpacing: charSpacing,
        fill: true,
        stroke: true,
        features: NO_LIGA,
      })
      .restore();
  });

  // --- 2. TITLE BANNER ---
  const bannerTop = 149.2;
  const bannerH = 20.6;
  doc.lineWidth(0.75);
  doc.rect(X0, bannerTop, totalW, bannerH).fillAndStroke(BLUE, GRID);
  const bannerBase = bannerTop + bannerH / 2 + 0.34 * 14;
  drawTextBaseline(data.title, X0, bannerBase, fCalibriBold, 14, '#FFFFFF', {
    width: totalW,
    align: 'center',
  });

  // --- 3. EMPLOYEE INFO TABLE ---
  const infoTop = 169.8;
  const infoRowH = 15.75;
  const cEdges = [15.4, 178.6, 380, 497, 577.9];
  const cWidths = [cEdges[1] - cEdges[0], cEdges[2] - cEdges[1], cEdges[3] - cEdges[2], cEdges[4] - cEdges[3]];

  const infoGridRows = [
    { lLabel: 'Emp ID', lVal: data.employee.employeeId, lBold: false, rLabel: 'Month', rVal: data.working.month, rBold: true },
    { lLabel: 'Emp Name', lVal: data.employee.name, lBold: true, rLabel: 'Month Days', rVal: data.working.monthDays, rBold: false },
    { lLabel: 'Designation', lVal: data.employee.designation, lBold: false, rLabel: 'Sundays', rVal: data.working.sundays, rBold: false },
    { lLabel: 'Department', lVal: data.employee.department, lBold: false, rLabel: 'Leaves', rVal: data.working.leaves, rBold: false },
    { lLabel: 'Date of Joining', lVal: data.employee.dateOfJoining, lBold: false, rLabel: 'Actual Working Days', rVal: data.working.actualWorkingDays, rBold: false },
    { lLabel: 'EPF UAN', lVal: data.employee.uan, lBold: false, rLabel: 'Pay Per Day (\u20B9)', rVal: data.working.payPerDay, rBold: false },
    { lLabel: 'ESIC No.', lVal: data.employee.esicNo, lBold: false, rLabel: 'Late Marks', rVal: data.working.lateMarks, rBold: false },
    { lLabel: 'Service Period', lVal: data.employee.servicePeriod, lBold: false, rLabel: 'PAN No.', rVal: data.employee.panNo, rBold: false },
  ];

  infoGridRows.forEach((r, idx) => {
    const ry = infoTop + idx * infoRowH;
    const base = ry + infoRowH / 2 + 0.34 * 12;

    doc.rect(cEdges[0], ry, cWidths[0], infoRowH).fillAndStroke(LABEL_FILL, GRID);
    doc.rect(cEdges[1], ry, cWidths[1], infoRowH).fillAndStroke('#FFFFFF', GRID);
    doc.rect(cEdges[2], ry, cWidths[2], infoRowH).fillAndStroke(LABEL_FILL, GRID);
    doc.rect(cEdges[3], ry, cWidths[3], infoRowH).fillAndStroke('#FFFFFF', GRID);

    drawTextBaseline(r.lLabel, cEdges[0] + 5, base, fCalibriBold, 12, NAVY);
    drawTextBaseline(r.lVal, cEdges[1] + 5, base, r.lBold ? fArialBold : fArial, 12, TEXT, {
      width: cWidths[1] - 10,
      ellipsis: true,
    });

    drawTextBaseline(r.rLabel, cEdges[2] + 5, base, fCalibriBold, 12, NAVY);
    drawTextBaseline(r.rVal, cEdges[3], base, r.rBold ? fCalibriBold : fArial, 12, TEXT, {
      width: cWidths[3] - 5,
      align: 'right',
    });
  });

  let y = infoTop + infoGridRows.length * infoRowH + 13;

  // --- Helper for 2-Column Amount Tables ---
  const col1X = 15.4;
  const col2X = 487.0;
  const col1W = col2X - col1X; // 471.6
  const col2W = X1 - col2X; // 90.9
  const normalRowH = 15.75;
  const headerRowH = 18.3;
  const totalRowH = 18.2;

  const drawAmountHeader = (leftTitle) => {
    doc.rect(col1X, y, col1W, headerRowH).fillAndStroke(NAVY, GRID);
    doc.rect(col2X, y, col2W, headerRowH).fillAndStroke(NAVY, GRID);
    const base = y + headerRowH / 2 + 0.34 * 12;
    drawTextBaseline(leftTitle, col1X, base, fArialBold, 12, '#FFFFFF', {
      width: col1W,
      align: 'center',
    });
    drawTextWithRupee('Amount (', ')', col2X, base, fArialBold, 12, '#FFFFFF', {
      align: 'center',
      boxWidth: col2W,
    });
    y += headerRowH;
  };

  const drawAmountRow = (label, amount, { bg = '#FFFFFF', bold = false, h = normalRowH, color = TEXT } = {}) => {
    const fontName = bold ? fArialBold : fCalibri;
    doc.rect(col1X, y, col1W, h).fillAndStroke(bg, GRID);
    doc.rect(col2X, y, col2W, h).fillAndStroke(bg, GRID);
    const base = y + h / 2 + 0.34 * 12;
    drawTextBaseline(label, col1X + 5, base, fontName, 12, color);
    drawTextBaseline(amount, col2X, base, fontName, 12, color, {
      width: col2W - 8,
      align: 'right',
    });
    y += h;
  };

  // --- 4. EARNINGS ---
  drawAmountHeader('EARNINGS');
  data.earnings.items.forEach((item, idx) => {
    drawAmountRow(item.label, item.amount, { bg: idx === 0 ? LABEL_FILL : '#FFFFFF' });
  });
  drawAmountRow('TOTAL', data.earnings.total, { bg: TOTAL_FILL, bold: true, h: totalRowH });
  y += 8;

  // --- 5. EMPLOYER CONTRIBUTION (only if > 0) & GROSS EARNINGS ---
  if (data.summary.employerEpfContribution > 0) {
    drawAmountHeader('EMPLOYER CONTRIBUTION');
    drawAmountRow('Employer\u2019s EPF Contribution', data.summary.employerEpfContribution);
    y += 8;
  }
  drawAmountRow('GROSS EARNINGS', data.summary.grossEarnings, { bg: TOTAL_FILL, bold: true, h: totalRowH });
  y += 8;

  // --- 6. DEDUCTIONS ---
  drawAmountHeader('DEDUCTIONS');
  data.deductions.items.forEach((item) => {
    drawAmountRow(item.label, item.amount);
  });
  drawAmountRow('TOTAL', data.deductions.total, { bg: TOTAL_FILL, bold: true, h: totalRowH });
  y += 8;

  // --- 7. NET PAYABLE SALARY & Amount in words ---
  drawAmountRow('NET PAYABLE SALARY', data.summary.netPayableSalary, {
    bg: NAVY,
    bold: true,
    h: totalRowH,
    color: '#FFFFFF',
  });

  const wordsSplitX = 130.0;
  const wordsLabelW = wordsSplitX - col1X; // 114.6
  const wordsValW = X1 - wordsSplitX; // 447.9
  doc.rect(col1X, y, wordsLabelW, totalRowH).fillAndStroke(LABEL_FILL, GRID);
  doc.rect(wordsSplitX, y, wordsValW, totalRowH).fillAndStroke('#FFFFFF', GRID);
  const wordsBase = y + totalRowH / 2 + 0.34 * 12;
  drawTextBaseline('Amount in words:', col1X + 5, wordsBase, fArialBold, 12, NAVY);
  drawTextBaseline(data.inWords, wordsSplitX, wordsBase, fArialBold, 12, TEXT, {
    width: wordsValW,
    align: 'center',
  });
  const tb = y + totalRowH;

  // --- 8. SIGNATURE BLOCK (centre x = 498) ---
  const sigCenterX = 498;
  const sigTop = tb + 11;
  const sigW = 92;
  const sigH = 52.1; // 92 / 1.7659
  if (fs.existsSync(SIGNATURE_STAMP_PATH)) {
    try {
      doc.image(SIGNATURE_STAMP_PATH, sigCenterX - sigW / 2, sigTop, {
        width: sigW,
        height: sigH,
      });
    } catch {
      // Ignore image decoding issues
    }
  }

  const authBase = sigTop + sigH + 10;
  doc.font(fCalibri).fontSize(12);
  const authW = doc.widthOfString('Authorised Signatory', { features: NO_LIGA });
  drawTextBaseline('Authorised Signatory', sigCenterX - authW / 2, authBase, fCalibri, 12, TEXT);

  const deptBase = sigTop + sigH + 23;
  const hrPart = 'HR Department ';
  const tlPart = '(Team Lead)';
  doc.font(fCalibriBold).fontSize(12);
  const hrW = doc.widthOfString(hrPart, { features: NO_LIGA });
  const tlW = doc.widthOfString(tlPart, { features: NO_LIGA });
  const fullDeptStartX = sigCenterX - (hrW + tlW) / 2;
  drawTextBaseline(hrPart, fullDeptStartX, deptBase, fCalibriBold, 12, NAVY);
  drawTextBaseline(tlPart, fullDeptStartX + hrW, deptBase, fCalibriBold, 12, BLUE);
}

/**
 * Generate a single-page A4 PDF Buffer matching the standard TruCode Payslip template.
 */
function generatePayslipPdfBuffer({ company, row, month, year }) {
  return generateBulkPayslipPdfBuffer({ company, rows: [row], month, year });
}

/**
 * Generate a multi-page A4 PDF Buffer (1 payslip per page) for one or more employees.
 */
function generateBulkPayslipPdfBuffer({ company, rows = [], month, year }) {
  const payslips = rows.map((row) => buildPayslipData({ company, row, month, year }));
  const periodLabel = formatPeriodLabel(month, year);
  const firstCompany = payslips[0]?.companyName || 'TRUCODE CODING SYSTEMS LIMITED';
  const title =
    payslips.length === 1
      ? `Payslip - ${payslips[0].employee.employeeId} - ${periodLabel}`
      : `Payslips - ${periodLabel} (${payslips.length} employees)`;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [612, 792],
      margin: 0,
      info: {
        Title: title,
        Author: firstCompany,
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fonts = registerPayslipFonts(doc);
    payslips.forEach((data, idx) => {
      if (idx > 0) doc.addPage();
      drawPayslipPage(doc, data, fonts);
    });

    doc.end();
  });
}

module.exports = {
  buildPayslipData,
  generatePayslipPdfBuffer,
  generateBulkPayslipPdfBuffer,
  numberToIndianWords,
  formatPeriodLabel,
};

