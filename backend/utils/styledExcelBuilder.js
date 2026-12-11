const ExcelJS = require('exceljs');

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

/** Format date cleanly as readable IST text (e.g. "11 Dec 2026") so Excel never shows "###". */
function formatReadableDate(value) {
  if (!value) return '—';
  if (typeof value === 'string' && /^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/.test(value.trim())) {
    return value.trim();
  }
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
 * Build a styled Excel workbook (.xlsx) matching the Petty Cash Excel UI:
 *  - Row 1: Deep Indigo merged title banner (#312E81)
 *  - Row 2: Soft Slate subtitle bar (#F1F5F9)
 *  - Row 4 (optional): Styled KPI summary strip
 *  - Header Row: Indigo (#4338CA) bold white text, frozen pane, AutoFilter, thin borders
 *  - Data Rows: Alternating zebra striping (#FFFFFF / #F8FAFC), generous spacing & column widths,
 *               readable dates (never "###"), optional color-coded status column
 */
async function buildStyledTableWorkbook({
  sheetName = 'Report',
  title = 'Report',
  subtitle = '',
  kpis = [], // Array of { label, value, color? }
  columns = [], // Array of { header, key, width, align?: 'left'|'center'|'right', bold?: boolean, isStatus?: boolean }
  rows = [],
} = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Trucode ERP';
  wb.created = new Date();
  wb.calcProperties = { fullCalcOnLoad: true };

  const safeSheet = String(sheetName || 'Report')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Report';

  const hasKpis = Array.isArray(kpis) && kpis.length > 0;
  const headerRowNum = hasKpis ? 6 : 4;
  const totalCols = Math.max(1, columns.length);

  const ws = wb.addWorksheet(safeSheet, {
    views: [{ state: 'frozen', ySplit: headerRowNum }],
  });

  // Row 1: Deep Indigo Title Banner
  ws.mergeCells(1, 1, 1, totalCols);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  // Row 2: Subtitle Bar
  ws.mergeCells(2, 1, 2, totalCols);
  const subCell = ws.getCell(2, 1);
  const exportedOn = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  subCell.value = subtitle
    ? `${subtitle}   |   Generated on: ${exportedOn}`
    : `Generated on: ${exportedOn}   |   Total Records: ${rows.length}`;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  ws.getRow(3).height = 8;

  // Optional Row 4: KPI Summary Strip
  if (hasKpis) {
    const kpiRow = ws.getRow(4);
    kpiRow.height = 23;
    const spanPerKpi = Math.max(2, Math.floor(totalCols / kpis.length));
    kpis.forEach((kpi, idx) => {
      const startCol = idx * spanPerKpi + 1;
      if (startCol + 1 > totalCols) return;
      const lblEndCol = Math.min(totalCols - 1, startCol + Math.max(0, spanPerKpi - 2));
      const valCol = lblEndCol + 1;

      if (lblEndCol > startCol) {
        ws.mergeCells(4, startCol, 4, lblEndCol);
      }
      const lblCell = kpiRow.getCell(startCol);
      lblCell.value = kpi.label;
      lblCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
      lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      lblCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      for (let c = startCol; c <= lblEndCol; c += 1) {
        kpiRow.getCell(c).border = THIN_BORDER;
      }

      const vCell = kpiRow.getCell(valCol);
      vCell.value = kpi.value;
      vCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: kpi.color || 'FF0F172A' } };
      vCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      vCell.alignment = { vertical: 'middle', horizontal: 'center' };
      vCell.border = THIN_BORDER;
    });
    ws.getRow(5).height = 8;
  }

  // Table Header Row
  const headerRow = ws.getRow(headerRowNum);
  headerRow.values = columns.map((col) => col.header);
  headerRow.height = 25;
  headerRow.eachCell((cell, colNumber) => {
    const colDef = columns[colNumber - 1] || {};
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4338CA' } };
    cell.border = THIN_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: colDef.align || 'left',
      wrapText: true,
    };
  });

  // Data Rows
  const firstDataRow = headerRowNum + 1;
  rows.forEach((rowObj, idx) => {
    const r = ws.getRow(firstDataRow + idx);
    r.values = columns.map((col) => {
      const val = rowObj[col.key];
      return val === undefined || val === null || val === '' ? '—' : val;
    });
    r.height = 21;
    const zebra = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

    r.eachCell((cell, colNumber) => {
      const colDef = columns[colNumber - 1] || {};
      let color = 'FF0F172A';
      if (colDef.isStatus) {
        const st = String(cell.value || '').toUpperCase();
        if (st.includes('PRESENT') || st.includes('ACTIVE') || st.includes('APPROVED') || st.includes('PAID')) {
          color = 'FF047857';
        } else if (st.includes('ABSENT') || st.includes('REJECT') || st.includes('INACTIVE')) {
          color = 'FFBE123C';
        } else if (st.includes('HALF') || st.includes('LEAVE') || st.includes('LATE') || st.includes('PENDING')) {
          color = 'FFB45309';
        }
      }
      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: Boolean(colDef.bold || colDef.isStatus),
        color: { argb: color },
      };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: zebra } };
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: 'middle',
        horizontal: colDef.align || 'left',
        wrapText: Boolean(colDef.wrapText),
      };
    });
  });

  // Enable AutoFilter on Header Row
  ws.autoFilter = {
    from: { row: headerRowNum, column: 1 },
    to: { row: headerRowNum, column: totalCols },
  };

  // Apply generous column widths so dates & text never show "###"
  ws.columns = columns.map((col) => ({ width: col.width || 18 }));

  return wb;
}

module.exports = {
  buildStyledTableWorkbook,
  formatReadableDate,
};
