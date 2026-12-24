const PDFDocument = require('pdfkit');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function toISTDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + IST_OFFSET_MS);
}

function formatDDMMYYYY(value) {
  const ist = toISTDate(value);
  if (!ist) return '-';
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function addMonthsClampedIST(value, monthsToAdd) {
  const ist = toISTDate(value);
  if (!ist) return null;
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate();

  const targetMonthIndex = m + monthsToAdd;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDay);

  // Return a UTC Date representing that IST calendar date (subtract IST offset)
  return new Date(Date.UTC(targetYear, targetMonth, clampedDay) - IST_OFFSET_MS);
}

function formatINR(num) {
  const n = Math.round(Number(num) || 0);
  return n.toLocaleString('en-IN');
}

function buildScheduleRows(loan, disbursalDate) {
  const principal = Math.round(Number(loan.sanctionedAmount || loan.requestedAmount) || 0);
  const annualRate = Number(loan.interestRate) || 14;
  const tenureMonths = Math.max(1, Math.round(Number(loan.tenureMonths) || 1));
  const monthlyRate = annualRate / 12 / 100;

  const calcEmi = (p, months) => {
    if (p <= 0 || months <= 0) return 0;
    if (monthlyRate === 0) return Math.ceil(p / months);
    const gf = Math.pow(1 + monthlyRate, months);
    const raw = (p * monthlyRate * gf) / (gf - 1);
    return Number.isFinite(raw) ? Math.ceil(raw) : p;
  };

  let opening = principal;
  let stdEmi = calcEmi(opening, tenureMonths);
  const disbursalIst = toISTDate(disbursalDate);
  const waiveFirstMonthInterest = disbursalIst ? disbursalIst.getUTCDate() > 20 : false;
  const rows = [];

  for (let m = 1; m <= tenureMonths; m += 1) {
    const isLast = m === tenureMonths;
    const interest = (m === 1 && waiveFirstMonthInterest)
      ? 0
      : (monthlyRate > 0 ? Math.round(opening * monthlyRate) : 0);
    let emi;
    let principalPart;
    if (isLast) {
      principalPart = opening;
      emi = opening + interest;
    } else {
      emi = Math.min(stdEmi, opening + interest);
      principalPart = Math.max(0, emi - interest);
    }
    const closing = Math.max(0, opening - principalPart);
    const dueDate = disbursalDate ? addMonthsClampedIST(disbursalDate, m - 1) : null;

    rows.push({
      no: m,
      dueDate: dueDate ? formatDDMMYYYY(dueDate) : `Month ${m}`,
      opening,
      emi,
      interest,
      principalPart,
      closing,
    });
    opening = closing;
    if (closing === 0 && !isLast) break;
  }

  return rows;
}

/**
 * Generate the 3-page Employee Loan Sanction & Allotment Letter PDF buffer.
 * - Page 1: Letterhead, Ref No, Addressee, Sanctioned Loan Details Table
 * - Page 2: Terms & Conditions + Employee Acceptance (without Authorized Signatory)
 * - Page 3: Annexure A - Repayment Schedule
 */
function generateSanctionLetterPdf(loan, companyDoc = null) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 50 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const companyName = String(
        companyDoc?.companyName || companyDoc?.name || 'TRUCODE CODING SYSTEMS LIMITED'
      ).toUpperCase();
      const companyCity = String(companyDoc?.city || 'Kolhapur');
      const empName = loan.employeeName || loan.user?.name || loan.user?.fullName || '-';
      const empCode = loan.employeeCode || loan.user?.employeeIdCode || '-';
      const designation = loan.designation || loan.user?.designation || '-';
      const department = loan.department || loan.user?.department || '-';
      const disbursalDate = loan.accountsApproval?.paidAt || loan.sanctionLetterIssuedAt || loan.createdAt;
      const tenureMonths = Math.max(1, Math.round(Number(loan.tenureMonths) || 1));
      const emiStartDate = disbursalDate;
      const lastEmiDate = addMonthsClampedIST(disbursalDate, tenureMonths - 1);
      const istYear = (toISTDate(disbursalDate) || new Date()).getUTCFullYear();
      const refNo = loan.sanctionLetterRefNo || `TCL/EL/${loan.applicationNo}/${istYear}`;
      const principal = Math.round(Number(loan.sanctionedAmount || loan.requestedAmount) || 0);
      const annualRate = Number(loan.interestRate) || 14;
      const schedule = buildScheduleRows(loan, disbursalDate);
      const emiDisplay = schedule[0]?.emi || Math.round(Number(loan.monthlyEmi) || 0);

      // ─── PAGE 1 ───────────────────────────────────────────────────────────────
      doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a').text(companyName, 50, 48);
      doc.font('Helvetica').fontSize(10.5).fillColor('#334155').text(companyCity, 50, 68);
      doc.moveTo(50, 86).lineTo(545, 86).lineWidth(1.5).strokeColor('#0f172a').stroke();

      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a')
        .text('EMPLOYEE LOAN SANCTION AND ALLOTMENT LETTER', 50, 102, { align: 'center', width: 495 });

      doc.font('Helvetica-Bold').fontSize(10).text(`Ref. No.: `, 50, 134, { continued: true })
        .font('Helvetica').text(refNo);
      doc.font('Helvetica-Bold').fontSize(10).text(`Date: `, 50, 150, { continued: true })
        .font('Helvetica').text(formatDDMMYYYY(disbursalDate));

      doc.font('Helvetica-Bold').fontSize(10).text('To,', 50, 178);
      doc.font('Helvetica-Bold').fontSize(10).text(`Mr./Ms. ${empName}`, 50, 194);
      doc.font('Helvetica').fontSize(10).text(`Employee ID: ${empCode}`, 50, 210);
      doc.text(`Designation: ${designation}`, 50, 225);
      doc.text(`Department: ${department}`, 50, 240);

      doc.font('Helvetica-Bold').fontSize(10.5).text('Subject: Sanction of Employee Loan', 50, 268);

      doc.font('Helvetica').fontSize(10).text(`Dear Mr./Ms. `, 50, 294, { continued: true })
        .font('Helvetica-Bold').text(`${empName},`);

      doc.font('Helvetica').fontSize(10).text(
        `We are pleased to inform you that your application for an Employee Loan has been approved by the Management of ${companyName} in accordance with the Company's Employee Loan Policy.`,
        50, 314, { width: 495, lineGap: 3 }
      );

      doc.font('Helvetica').fontSize(10).text('The details of the sanctioned loan are as follows:', 50, 358);

      const particulars = [
        ['Name of Employee', empName],
        ['Employee ID', empCode],
        ['Loan A/c No.', loan.applicationNo || '-'],
        ['Sanctioned Loan Amount', `Rs. ${formatINR(principal)}`],
        ['Date of Disbursal', formatDDMMYYYY(disbursalDate)],
        ['Rate of Interest', `${annualRate}% p.a.`],
        ['Tenure of Loan', `${tenureMonths} Months`],
        ['No. of Instalments', `${tenureMonths} EMIs`],
        ['EMI Amount', `Rs. ${formatINR(emiDisplay)}`],
        ['EMI Start Date', formatDDMMYYYY(emiStartDate)],
        ['Last EMI Date', formatDDMMYYYY(lastEmiDate)],
      ];

      let y = 380;
      const col1W = 195;
      const col2W = 300;
      const rowH = 22;

      // Table Header
      doc.rect(50, y, col1W + col2W, rowH).fillAndStroke('#e2e8f0', '#64748b');
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a')
        .text('Particulars', 58, y + 6, { width: col1W - 16 })
        .text('Details', 50 + col1W + 8, y + 6, { width: col2W - 16 });
      doc.moveTo(50 + col1W, y).lineTo(50 + col1W, y + rowH).strokeColor('#64748b').stroke();
      y += rowH;

      particulars.forEach(([label, val], idx) => {
        doc.rect(50, y, col1W + col2W, rowH)
          .fillAndStroke(idx % 2 === 1 ? '#f8fafc' : '#ffffff', '#94a3b8');
        doc.moveTo(50 + col1W, y).lineTo(50 + col1W, y + rowH).strokeColor('#94a3b8').stroke();
        doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a')
          .text(label, 58, y + 6, { width: col1W - 16 })
          .font('Helvetica-Bold')
          .text(String(val), 50 + col1W + 8, y + 6, { width: col2W - 16 });
        y += rowH;
      });

      // ─── PAGE 2 ───────────────────────────────────────────────────────────────
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a').text('Terms and Conditions:', 50, 50);

      const terms = [
        `1. The loan has been sanctioned under the Employee Loan Policy of ${companyName} as amended from time to time.`,
        '2. The Employee shall repay the loan together with applicable interest through monthly salary deductions as per the repayment schedule attached as Annexure A.',
        '3. In the event of any approved EMI deferment, interest shall continue to accrue on the outstanding principal amount and a deferment charge of Rs. 500 per deferred EMI shall be applicable.',
        '4. The Employee shall not be eligible for any Salary Advance during the period in which the loan remains outstanding.',
        '5. If the salary payable in any month prior to EMI deduction is insufficient to recover the scheduled EMI, the EMI shall be carried forward and charges shall be levied in accordance with the Employee Loan Policy.',
        '6. If the Employee resigns before full repayment of the loan, the entire outstanding principal, accrued interest and all other applicable charges shall become immediately due and payable.',
        '7. The Company shall be entitled to recover any outstanding loan amount, interest, charges, penalties and costs from salary, bonus, leave encashment, full and final settlement dues and any other amounts payable to the Employee, to the extent permitted by law.',
        '8. The Employee confirms that he/she has read, understood and agreed to comply with the Employee Loan Policy and all terms governing the loan.',
      ];

      let ty = 72;
      terms.forEach((line) => {
        doc.font('Helvetica').fontSize(9.5).fillColor('#1e293b')
          .text(line, 66, ty, { width: 479, lineGap: 2 });
        ty = doc.y + 6;
      });

      ty += 10;
      doc.font('Helvetica').fontSize(10).fillColor('#0f172a')
        .text('Kindly sign and return the duplicate copy of this letter as a token of acceptance.', 50, ty);
      doc.text('We wish you all the best.', 50, ty + 16);

      // ─── PAGE 3: ANNEXURE A ───────────────────────────────────────────────────
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#b91c1c').text('ANNEXURE A', 50, 50);
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text('REPAYMENT SCHEDULE', 50, 68);

      const cols = [
        { label: 'EMI\nNo.', w: 38, align: 'center' },
        { label: 'Due\nDate', w: 72, align: 'center' },
        { label: 'Opening\nPrincipal\n(Rs.)', w: 80, align: 'right' },
        { label: 'EMI\nAmount\n(Rs.)', w: 75, align: 'right' },
        { label: 'Interest\nComponent\n(Rs.)', w: 75, align: 'right' },
        { label: 'Principal\nComponent\n(Rs.)', w: 75, align: 'right' },
        { label: 'Closing\nPrincipal\n(Rs.)', w: 80, align: 'right' },
      ];
      const totalW = cols.reduce((s, c) => s + c.w, 0);

      const drawScheduleHeader = (startY) => {
        const hdrH = 40;
        doc.rect(50, startY, totalW, hdrH).fillAndStroke('#e2e8f0', '#64748b');
        let x = 50;
        cols.forEach((c) => {
          doc.moveTo(x, startY).lineTo(x, startY + hdrH).strokeColor('#64748b').stroke();
          doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0f172a')
            .text(c.label, x + 4, startY + 5, { width: c.w - 8, align: c.align === 'center' ? 'center' : 'left' });
          x += c.w;
        });
        doc.moveTo(50 + totalW, startY).lineTo(50 + totalW, startY + hdrH).strokeColor('#64748b').stroke();
        return startY + hdrH;
      };

      let sy = drawScheduleHeader(92);
      const sRowH = 22;

      schedule.forEach((r, idx) => {
        if (sy + sRowH > 770) {
          doc.addPage();
          sy = drawScheduleHeader(50);
        }
        doc.rect(50, sy, totalW, sRowH).fillAndStroke(idx % 2 === 1 ? '#f8fafc' : '#ffffff', '#94a3b8');
        const vals = [
          String(r.no),
          r.dueDate,
          formatINR(r.opening),
          formatINR(r.emi),
          formatINR(r.interest),
          formatINR(r.principalPart),
          formatINR(r.closing),
        ];
        let x = 50;
        cols.forEach((c, cIdx) => {
          doc.moveTo(x, sy).lineTo(x, sy + sRowH).strokeColor('#94a3b8').stroke();
          doc.font(cIdx === 3 ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor('#0f172a')
            .text(vals[cIdx], x + 4, sy + 7, { width: c.w - 8, align: c.align });
          x += c.w;
        });
        doc.moveTo(50 + totalW, sy).lineTo(50 + totalW, sy + sRowH).strokeColor('#94a3b8').stroke();
        sy += sRowH;
      });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  generateSanctionLetterPdf,
};
