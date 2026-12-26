import { ChevronLeft, ChevronRight, Download, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import './payslipFonts.css';

const fmt = (v) => Math.round(Number(v) || 0);

const NAVY = '#1F3A5F';
const BLUE = '#2E5597';
const LABEL_FILL = '#EAF0F8';
const TOTAL_FILL = '#D9E2F3';
const GRID = '#BFBFBF';
const TEXT = '#000000';
const ADDR_TEXT = '#1A1A1A';

const DEFAULT_ADDRESS_LINES = [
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
];

const PT_TO_PX = 96 / 72;

function measureAddressLetterSpacings(lines) {
  if (typeof document === 'undefined') return lines.map(() => 0);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return lines.map(() => 0);
  ctx.font = `400 ${8.8 * PT_TO_PX}px PayslipLiberationNarrow`;
  return lines.map(({ text, targetRight }) => {
    if (text.length <= 1) return 0;
    const naturalPt = ctx.measureText(text).width / PT_TO_PX;
    return (targetRight - 16.44 - naturalPt) / (text.length - 1);
  });
}

const cellBorder = `0.75pt solid ${GRID}`;

const PayslipPreviewModal = ({
  open,
  payslip,
  payslips = [],
  downloading = false,
  onDownload,
  onClose,
}) => {
  const list = payslips.length > 0 ? payslips : payslip ? [payslip] : [];
  const [activeIndex, setActiveIndex] = useState(0);
  const [addrSpacings, setAddrSpacings] = useState(() => DEFAULT_ADDRESS_LINES.map(() => 0));

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const compute = () => {
      if (!cancelled) {
        setAddrSpacings(measureAddressLetterSpacings(DEFAULT_ADDRESS_LINES));
      }
    };
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(compute);
    } else {
      compute();
    }
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open || list.length === 0) return null;

  const handleClose = () => {
    setActiveIndex(0);
    onClose?.();
  };

  const safeIndex = Math.min(activeIndex, list.length - 1);
  const current = list[safeIndex];
  const isMulti = list.length > 1;
  const {
    companyName,
    companyHeader,
    title,
    periodLabel,
    employee,
    earnings,
    deductions,
    summary,
    working,
    inWords,
  } = current;

  const leftInfoRows = [
    ['Emp ID', employee?.employeeId || ''],
    ['Emp Name', employee?.name || ''],
    ['Designation', employee?.designation || ''],
    ['Department', employee?.department || ''],
    ['Date of Joining', employee?.dateOfJoining || ''],
    ['EPF UAN', employee?.uan || '-'],
    ['ESIC No.', employee?.esicNo || '-'],
    ['Service Period', employee?.servicePeriod || '-'],
  ];

  const rightInfoRows = [
    ['Month', working?.month || periodLabel],
    ['Month Days', fmt(working?.monthDays)],
    ['Sundays', fmt(working?.sundays)],
    ['Leaves', working?.leaves ?? 0],
    ['Actual Working Days', working?.actualWorkingDays ?? 0],
    ['Pay Per Day (\u20B9)', fmt(working?.payPerDay)],
    ['Late Marks', fmt(working?.lateMarks)],
    ['PAN No.', employee?.panNo || '-'],
  ];

  const addressLines = companyHeader?.addressLines || DEFAULT_ADDRESS_LINES;

  const renderAmountHeader = (leftTitle) => (
    <thead>
      <tr style={{ height: '18.3pt', backgroundColor: NAVY }}>
        <th
          style={{
            width: '471.6pt',
            border: cellBorder,
            fontFamily: 'PayslipLiberation',
            fontWeight: 700,
            fontSize: '12pt',
            color: '#FFFFFF',
            textAlign: 'center',
            padding: 0,
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
          }}
        >
          {leftTitle}
        </th>
        <th
          style={{
            width: '90.9pt',
            border: cellBorder,
            fontFamily: 'PayslipLiberation',
            fontWeight: 700,
            fontSize: '12pt',
            color: '#FFFFFF',
            textAlign: 'center',
            padding: 0,
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
          }}
        >
          Amount (<span style={{ fontFamily: 'PayslipCarlito', fontWeight: 700 }}>{'\u20B9'}</span>)
        </th>
      </tr>
    </thead>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4"
      onClick={handleClose}
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 bg-slate-50/90">
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-900 truncate">
              Payslip Preview — {employee?.name} ({periodLabel})
            </h3>
            <p className="text-[11px] text-slate-500 font-medium">
              View-only salary slip · Download as PDF using the button on the right
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isMulti && (
              <div className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700">
                <button
                  type="button"
                  onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                  disabled={safeIndex === 0}
                  aria-label="Previous payslip"
                  className="p-0.5 rounded hover:bg-slate-100 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft size={14} />
                </button>
                <span className="px-1 tabular-nums">
                  {safeIndex + 1} / {list.length}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveIndex((i) => Math.min(list.length - 1, i + 1))}
                  disabled={safeIndex === list.length - 1}
                  aria-label="Next payslip"
                  className="p-0.5 rounded hover:bg-slate-100 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onDownload}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {downloading
                ? 'Downloading...'
                : isMulti
                ? `Download ${list.length} PDFs`
                : 'Download PDF'}
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close payslip preview"
              className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* View-Only Payslip Body on 612pt US Letter Canvas */}
        <div className="overflow-auto p-4 sm:p-6 bg-slate-200/70">
          <div
            className="mx-auto select-none shadow-sm"
            style={{
              width: '612pt',
              backgroundColor: '#FFFFFF',
              position: 'relative',
              boxSizing: 'border-box',
              paddingBottom: '20pt',
            }}
          >
            {/* Header Block (top 0..149.2pt, NO horizontal rule below) */}
            <div style={{ position: 'relative', width: '612pt', height: '149.2pt' }}>
              {/* Logo drawn before address text, explicit stretched box 153.7 x 102.1pt */}
              <img
                src="/trucode-logo.jpg"
                alt={companyName}
                style={{
                  position: 'absolute',
                  left: '421.3pt',
                  top: '33.0pt',
                  width: '153.7pt',
                  height: '102.1pt',
                  objectFit: 'fill',
                  border: 'none',
                  backgroundColor: 'transparent',
                  boxShadow: 'none',
                }}
              />

              {/* Company Name */}
              <div
                style={{
                  position: 'absolute',
                  left: '18.1pt',
                  top: '37.0pt',
                  fontFamily: 'PayslipCaladea',
                  fontWeight: 700,
                  fontSize: '18pt',
                  lineHeight: 1,
                  color: NAVY,
                  whiteSpace: 'nowrap',
                }}
              >
                {companyHeader?.name || companyName}
              </div>

              {/* 5 Address Lines (one weight, thin 0.12pt stroke, stretched to exact right edge) */}
              {addressLines.map((line, idx) => (
                <div
                  key={idx}
                  style={{
                    position: 'absolute',
                    left: '16.44pt',
                    top: `${line.baseline - 7.8}pt`,
                    fontFamily: 'PayslipLiberationNarrow',
                    fontWeight: 400,
                    fontSize: '8.8pt',
                    lineHeight: 1,
                    color: ADDR_TEXT,
                    WebkitTextStroke: `0.12pt ${ADDR_TEXT}`,
                    whiteSpace: 'nowrap',
                    letterSpacing: `${addrSpacings[idx] || 0}pt`,
                  }}
                >
                  {line.text}
                </div>
              ))}
            </div>

            {/* Tables Container (x = 15.4 .. 577.9, width = 562.5pt) */}
            <div style={{ marginLeft: '15.4pt', width: '562.5pt' }}>
              {/* Title Banner */}
              <div
                style={{
                  width: '562.5pt',
                  height: '20.6pt',
                  backgroundColor: BLUE,
                  border: cellBorder,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: 'PayslipCarlito',
                  fontWeight: 700,
                  fontSize: '14pt',
                  color: '#FFFFFF',
                  whiteSpace: 'nowrap',
                }}
              >
                {title || `SALARY SLIP FOR ${periodLabel}`}
              </div>

              {/* Employee Info Table (8 rows x 15.75pt, marginTop: 0, gap after: 13pt) */}
              <table
                style={{
                  width: '562.5pt',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                  marginBottom: '13pt',
                }}
              >
                <colgroup>
                  <col style={{ width: '163.2pt' }} />
                  <col style={{ width: '201.4pt' }} />
                  <col style={{ width: '117.0pt' }} />
                  <col style={{ width: '80.9pt' }} />
                </colgroup>
                <tbody>
                  {leftInfoRows.map(([lLabel, lVal], idx) => {
                    const [rLabel, rVal] = rightInfoRows[idx] || ['', ''];
                    const isEmpName = lLabel === 'Emp Name';
                    const isMonth = rLabel === 'Month';
                    return (
                      <tr key={lLabel} style={{ height: '15.75pt' }}>
                        <td
                          style={{
                            border: cellBorder,
                            backgroundColor: LABEL_FILL,
                            fontFamily: 'PayslipCarlito',
                            fontWeight: 700,
                            fontSize: '12pt',
                            color: NAVY,
                            padding: '0 0 0 5pt',
                            whiteSpace: 'nowrap',
                            verticalAlign: 'middle',
                          }}
                        >
                          {lLabel}
                        </td>
                        <td
                          style={{
                            border: cellBorder,
                            backgroundColor: '#FFFFFF',
                            fontFamily: 'PayslipLiberation',
                            fontWeight: isEmpName ? 700 : 400,
                            fontSize: '12pt',
                            color: TEXT,
                            padding: '0 4pt 0 5pt',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            verticalAlign: 'middle',
                          }}
                        >
                          {lVal}
                        </td>
                        <td
                          style={{
                            border: cellBorder,
                            backgroundColor: LABEL_FILL,
                            fontFamily: 'PayslipCarlito',
                            fontWeight: 700,
                            fontSize: '12pt',
                            color: NAVY,
                            padding: '0 0 0 5pt',
                            whiteSpace: 'nowrap',
                            verticalAlign: 'middle',
                          }}
                        >
                          {rLabel}
                        </td>
                        <td
                          style={{
                            border: cellBorder,
                            backgroundColor: '#FFFFFF',
                            fontFamily: isMonth ? 'PayslipCarlito' : 'PayslipLiberation',
                            fontWeight: isMonth ? 700 : 400,
                            fontSize: '12pt',
                            color: TEXT,
                            textAlign: 'right',
                            padding: '0 5pt 0 0',
                            whiteSpace: 'nowrap',
                            verticalAlign: 'middle',
                          }}
                        >
                          {rVal}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* EARNINGS Table */}
              <table
                style={{
                  width: '562.5pt',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                  marginBottom: '8pt',
                }}
              >
                {renderAmountHeader('EARNINGS')}
                <tbody>
                  {(earnings?.items || []).map((item, idx) => (
                    <tr
                      key={item.label}
                      style={{
                        height: '15.75pt',
                        backgroundColor: idx === 0 ? LABEL_FILL : '#FFFFFF',
                      }}
                    >
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          padding: '0 0 0 5pt',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        {item.label}
                      </td>
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          textAlign: 'right',
                          padding: '0 8pt 0 0',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        {fmt(item.amount)}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ height: '18.2pt', backgroundColor: TOTAL_FILL }}>
                    <td
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        padding: '0 0 0 5pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      TOTAL
                    </td>
                    <td
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        textAlign: 'right',
                        padding: '0 8pt 0 0',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      {fmt(earnings?.total)}
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* EMPLOYER CONTRIBUTION (only if > 0) */}
              {summary?.employerEpfContribution > 0 && (
                <table
                  style={{
                    width: '562.5pt',
                    borderCollapse: 'collapse',
                    tableLayout: 'fixed',
                    marginBottom: '8pt',
                  }}
                >
                  {renderAmountHeader('EMPLOYER CONTRIBUTION')}
                  <tbody>
                    <tr style={{ height: '15.75pt', backgroundColor: '#FFFFFF' }}>
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          padding: '0 0 0 5pt',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        Employer&rsquo;s EPF Contribution
                      </td>
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          textAlign: 'right',
                          padding: '0 8pt 0 0',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        {fmt(summary?.employerEpfContribution)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              )}

              {/* Standalone GROSS EARNINGS Row */}
              <table
                style={{
                  width: '562.5pt',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                  marginBottom: '8pt',
                }}
              >
                <tbody>
                  <tr style={{ height: '18.2pt', backgroundColor: TOTAL_FILL }}>
                    <td
                      style={{
                        width: '471.6pt',
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        padding: '0 0 0 5pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      GROSS EARNINGS
                    </td>
                    <td
                      style={{
                        width: '90.9pt',
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        textAlign: 'right',
                        padding: '0 8pt 0 0',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      {fmt(summary?.grossEarnings)}
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* DEDUCTIONS Table */}
              <table
                style={{
                  width: '562.5pt',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                  marginBottom: '8pt',
                }}
              >
                {renderAmountHeader('DEDUCTIONS')}
                <tbody>
                  {(deductions?.items || []).map((item) => (
                    <tr key={item.label} style={{ height: '15.75pt', backgroundColor: '#FFFFFF' }}>
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          padding: '0 0 0 5pt',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        {item.label}
                      </td>
                      <td
                        style={{
                          border: cellBorder,
                          fontFamily: 'PayslipCarlito',
                          fontWeight: 400,
                          fontSize: '12pt',
                          color: TEXT,
                          textAlign: 'right',
                          padding: '0 8pt 0 0',
                          whiteSpace: 'nowrap',
                          verticalAlign: 'middle',
                        }}
                      >
                        {fmt(item.amount)}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ height: '18.2pt', backgroundColor: TOTAL_FILL }}>
                    <td
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        padding: '0 0 0 5pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      TOTAL
                    </td>
                    <td
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        textAlign: 'right',
                        padding: '0 8pt 0 0',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      {fmt(deductions?.total)}
                    </td>
                  </tr>
                </tbody>
              </table>

              {/* NET PAYABLE SALARY + Amount in words */}
              <table
                style={{
                  width: '562.5pt',
                  borderCollapse: 'collapse',
                  tableLayout: 'fixed',
                }}
              >
                <colgroup>
                  <col style={{ width: '114.6pt' }} />
                  <col style={{ width: '357.0pt' }} />
                  <col style={{ width: '90.9pt' }} />
                </colgroup>
                <tbody>
                  <tr style={{ height: '18.2pt', backgroundColor: NAVY }}>
                    <td
                      colSpan={2}
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: '#FFFFFF',
                        padding: '0 0 0 5pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      NET PAYABLE SALARY
                    </td>
                    <td
                      style={{
                        border: cellBorder,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: '#FFFFFF',
                        textAlign: 'right',
                        padding: '0 8pt 0 0',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      {fmt(summary?.netPayableSalary)}
                    </td>
                  </tr>
                  <tr style={{ height: '18.2pt' }}>
                    <td
                      style={{
                        border: cellBorder,
                        backgroundColor: LABEL_FILL,
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: NAVY,
                        padding: '0 0 0 5pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      Amount in words:
                    </td>
                    <td
                      colSpan={2}
                      style={{
                        border: cellBorder,
                        backgroundColor: '#FFFFFF',
                        fontFamily: 'PayslipLiberation',
                        fontWeight: 700,
                        fontSize: '12pt',
                        color: TEXT,
                        textAlign: 'center',
                        padding: '0 6pt',
                        whiteSpace: 'nowrap',
                        verticalAlign: 'middle',
                      }}
                    >
                      {inWords}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Signature Block centred on x = 498pt (marginLeft 15.4 + width 562.5 => center 498pt) */}
            <div
              style={{
                marginTop: '11pt',
                marginLeft: '384pt',
                width: '228pt',
                textAlign: 'center',
              }}
            >
              <img
                src="/hr-signature-stamp.png"
                alt="Authorised Signatory Stamp"
                style={{
                  width: '92pt',
                  height: '52.1pt',
                  display: 'block',
                  margin: '0 auto',
                  border: 'none',
                  backgroundColor: 'transparent',
                }}
              />
              <div
                style={{
                  marginTop: '1pt',
                  fontFamily: 'PayslipCarlito',
                  fontWeight: 400,
                  fontSize: '12pt',
                  lineHeight: '13pt',
                  color: TEXT,
                  whiteSpace: 'nowrap',
                }}
              >
                Authorised Signatory
              </div>
              <div
                style={{
                  fontFamily: 'PayslipCarlito',
                  fontWeight: 700,
                  fontSize: '12pt',
                  lineHeight: '13pt',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ color: NAVY }}>HR Department </span>
                <span style={{ color: BLUE }}>(Team Lead)</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PayslipPreviewModal;
