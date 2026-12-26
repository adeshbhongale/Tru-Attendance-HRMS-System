const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const { z } = require('zod');
const Employee = require('../../../../models/Employee');
const Company = require('../../../../models/Company');
const CompanySetting = require('../../../../models/CompanySetting');
const PayrollEntry = require('../models/PayrollEntry');
const {
  getPayrollData,
  recalculateSingleRow,
  compareYearMonth,
  getCurrentISTYearMonth,
  isPreviousMonth,
  ensurePayrollPolicyHistory,
  resolvePayrollSettingsForMonth,
  extractRowSnapshot,
} = require('../services/payrollService');
const {
  closeCompletedLoansForVerifiedPayroll,
  recordPaidLoanInstallmentForPayroll,
} = require('../../loan/services/loanClosureService');
const {
  buildPayslipData,
  generatePayslipPdfBuffer,
  generateBulkPayslipPdfBuffer,
  formatPeriodLabel,
} = require('../services/payslipPdfService');
const access = require('../../expense/services/expenseAccess');
const { formatDateDDMMYYYY } = require('../services/calendarService');
const { PAY_PER_DAY_DIVISOR, parseTime, roundUpRupee } = require('../services/payrollCalculator');

const strictIntParam = (min, max, fieldName) =>
  z
    .preprocess((val) => {
      if (val === undefined || val === null || String(val).trim() === '') return NaN;
      const str = String(val).trim();
      if (!/^\d+$/.test(str)) return NaN;
      return Number(str);
    }, z.number({ invalid_type_error: `${fieldName} must be an integer` }).int().min(min).max(max));

const monthYearQuerySchema = z.object({
  month: strictIntParam(1, 12, 'month'),
  year: strictIntParam(1970, 2100, 'year'),
});

const patchEntrySchema = z.object({
  employeeObjectId: z
    .string({ required_error: 'employeeObjectId is required' })
    .trim()
    .refine((v) => mongoose.Types.ObjectId.isValid(v), 'Invalid employeeObjectId'),
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(1970).max(2100),
  leaves: z
    .union([
      z.null(),
      z
        .number()
        .int('leaves must be a whole integer (0, 1, 2, ...)')
        .min(0, 'leaves must be >= 0'),
    ])
    .optional(),
  lateDeductionOverride: z
    .union([z.null(), z.number().int('lateDeductionOverride must be an integer').min(0)])
    .optional(),
  halfDayDeductionOverride: z
    .union([z.null(), z.number().int('halfDayDeductionOverride must be an integer').min(0)])
    .optional(),
  otherDeduction: z
    .number()
    .min(0, 'otherDeduction must be >= 0')
    .refine(Number.isFinite, 'otherDeduction must be finite')
    .optional(),
  grossSalary: z
    .number()
    .min(0, 'grossSalary must be >= 0')
    .refine(Number.isFinite, 'grossSalary must be a finite number')
    .optional(),
  basicPay: z
    .number()
    .min(0, 'basicPay must be >= 0')
    .refine(Number.isFinite, 'basicPay must be a finite number')
    .optional(),
  uan: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\d{12}$/.test(v), 'UAN must be exactly 12 numeric digits')
    .optional(),
  pf: z.number().min(0, 'pf must be >= 0').refine(Number.isFinite, 'pf must be finite').optional(),
  esic: z.number().min(0, 'esic must be >= 0').refine(Number.isFinite, 'esic must be finite').optional(),
  pt: z.number().min(0, 'pt must be >= 0').refine(Number.isFinite, 'pt must be finite').optional(),
  ptOverride: z
    .union([z.null(), z.number().min(0, 'ptOverride must be >= 0').refine(Number.isFinite)])
    .optional(),
  statutoryTotalOverride: z
    .union([z.null(), z.number().min(0, 'statutoryTotalOverride must be >= 0').refine(Number.isFinite)])
    .optional(),
  retentionOverride: z
    .union([z.null(), z.number().min(0, 'retentionOverride must be >= 0').refine(Number.isFinite)])
    .optional(),
  advance: z.number().min(0, 'advance must be >= 0').refine(Number.isFinite, 'advance must be finite').optional(),
  loan: z.number().min(0, 'loan must be >= 0').refine(Number.isFinite, 'loan must be finite').optional(),
  incentive: z.number().min(0, 'incentive must be >= 0').refine(Number.isFinite, 'incentive must be finite').optional(),
  salaryOnHold: z.boolean().optional(),
  salarySlab: z.enum(['7-10', '11-13', '14-16', '']).optional(),
  basicSalary: z.number().min(0, 'basicSalary must be >= 0').refine(Number.isFinite, 'basicSalary must be finite').optional(),
  da: z.number().min(0, 'da must be >= 0').refine(Number.isFinite, 'da must be finite').optional(),
  basicDA: z.number().min(0, 'basicDA must be >= 0').refine(Number.isFinite, 'basicDA must be finite').optional(),
  hra: z.number().min(0, 'hra must be >= 0').refine(Number.isFinite, 'hra must be finite').optional(),
  washingAllowance: z
    .number()
    .min(0, 'washingAllowance must be >= 0')
    .refine(Number.isFinite, 'washingAllowance must be finite')
    .optional(),
  otherAllowance: z
    .number()
    .min(0, 'otherAllowance must be >= 0')
    .refine(Number.isFinite, 'otherAllowance must be finite')
    .optional(),
  verified: z.boolean().optional(),
  confirmLockedEdit: z.boolean().optional(),
});

const timeHHMMRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

const payrollSettingsSchema = z
  .object({
    month: z.number().int().min(1).max(12).optional(),
    year: z.number().int().min(1970).max(2100).optional(),
    lateStartTime: z
      .string()
      .trim()
      .regex(timeHHMMRegex, 'lateStartTime must be in HH:MM (24-hour) format')
      .optional(),
    halfDayTime: z
      .string()
      .trim()
      .regex(timeHHMMRegex, 'halfDayTime must be in HH:MM (24-hour) format')
      .optional(),
    lateFlatAmount: z
      .number()
      .int('lateFlatAmount must be a whole rupee integer')
      .min(0, 'lateFlatAmount must be >= 0')
      .optional(),
    allowedLateMarks: z
      .number()
      .int('allowedLateMarks must be a whole integer')
      .min(0, 'allowedLateMarks must be >= 0')
      .optional(),
    approvedLeaveMultiplier: z
      .number()
      .min(0, 'approvedLeaveMultiplier must be >= 0')
      .refine(Number.isFinite, 'approvedLeaveMultiplier must be finite')
      .optional(),
    uninformedAbsentMultiplier: z
      .number()
      .min(0, 'uninformedAbsentMultiplier must be >= 0')
      .refine(Number.isFinite, 'uninformedAbsentMultiplier must be finite')
      .optional(),
    rejectedLeaveAbsentMultiplier: z
      .number()
      .min(0, 'rejectedLeaveAbsentMultiplier must be >= 0')
      .refine(Number.isFinite, 'rejectedLeaveAbsentMultiplier must be finite')
      .optional(),
    retentionPercentage: z
      .number()
      .min(0, 'retentionPercentage must be >= 0')
      .max(100, 'retentionPercentage must be <= 100')
      .refine(Number.isFinite, 'retentionPercentage must be finite')
      .optional(),
  })
  .refine(
    (data) => (data.month === undefined) === (data.year === undefined),
    {
      message: 'month and year must both be provided together',
      path: ['month'],
    }
  )
  .refine(
    (data) => {
      if (data.lateStartTime && data.halfDayTime) {
        return parseTime(data.halfDayTime, '10:30') >= parseTime(data.lateStartTime, '09:30');
      }
      return true;
    },
    {
      message: 'halfDayTime must be on or after lateStartTime',
      path: ['halfDayTime'],
    }
  );

const normRole = (v) => String(v || '').trim().toLowerCase().replace(/[-\s]/g, '_');
const SUPER_OR_COMPANY_ADMIN_ROLES = [
  'superadmin',
  'super_admin',
  'tcsa1',
  'admin',
  'company_admin',
  'companyadmin',
  'tcca1',
];

function isSuperOrCompanyAdmin(user) {
  if (!user) return false;
  if (user.scope === 'GLOBAL') return true;
  const role = normRole(user.role);
  const roleCode = normRole(user.roleCode);
  return (
    SUPER_OR_COMPANY_ADMIN_ROLES.includes(role) ||
    SUPER_OR_COMPANY_ADMIN_ROLES.includes(roleCode)
  );
}

function resolveTenantCompany(req) {
  const cid = req.tenant?.companyId || req.companyId || null;
  if (!cid || !mongoose.Types.ObjectId.isValid(String(cid))) {
    return null;
  }
  return new mongoose.Types.ObjectId(String(cid));
}

/**
 * GET /api/payroll?month=<1-12>&year=<yyyy>
 */
exports.getPayroll = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company context is required. Please select a company.',
      });
    }

    const parsed = monthYearQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join('; ');
      return res.status(400).json({
        success: false,
        message: `Invalid month or year: ${msg}`,
      });
    }

    const { month, year } = parsed.data;
    const data = await getPayrollData({ companyId, month, year });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to load payroll data.',
    });
  }
};

/**
 * PATCH /api/payroll/entry
 */
exports.updatePayrollEntry = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company context is required. Please select a company.',
      });
    }

    const parsed = patchEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({
        success: false,
        message: `Validation error: ${msg}`,
      });
    }

    const {
      employeeObjectId,
      month,
      year,
      leaves,
      lateDeductionOverride,
      halfDayDeductionOverride,
      otherDeduction,
      grossSalary,
      basicPay,
      uan,
      pf,
      esic,
      pt,
      ptOverride,
      statutoryTotalOverride,
      retentionOverride,
      advance,
      loan,
      incentive,
      salaryOnHold,
      salarySlab,
      basicSalary,
      da,
      basicDA,
      hra,
      washingAllowance,
      otherAllowance,
      verified,
      confirmLockedEdit,
    } = parsed.data;

    // Verify the employee belongs to the caller's company
    const employee = await Employee.findOne({
      _id: employeeObjectId,
      companyId,
    }).populate('userId', 'employmentStatus payrollEnabled');

    if (!employee) {
      return res.status(404).json({
        success: false,
        message: 'Employee not found in this company.',
      });
    }

    if (employee.payrollEnabled === false || employee.userId?.payrollEnabled === false) {
      return res.status(400).json({
        success: false,
        message: 'Payroll calculation is turned OFF for this employee.',
      });
    }

    // Check if this previous-month employee salary is verified & locked
    const isPrevMonth = isPreviousMonth(year, month);
    const existingEntry = await PayrollEntry.findOne({
      companyId,
      employee: employee._id,
      month,
      year,
    }).lean();

    const isCurrentlyLocked = Boolean(isPrevMonth && existingEntry?.verified);
    if (isCurrentlyLocked && !confirmLockedEdit) {
      return res.status(409).json({
        success: false,
        code: 'PAYROLL_ROW_LOCKED',
        requiresConfirmation: true,
        message:
          "This employee's verified salary for the previous month is locked. Please confirm with HR Admin before changing any field.",
      });
    }

    const effectiveEmploymentStatus =
      (isPrevMonth && (existingEntry?.lockedSnapshot?.employmentStatus || existingEntry?.employmentStatusOverride)) ||
      employee.userId?.employmentStatus ||
      employee.employmentStatus ||
      'Training';
    const isPermanent = String(effectiveEmploymentStatus).trim().toLowerCase() === 'permanent';

    // Validate UAN up front before any DB writes
    let trimmedUan;
    if (uan !== undefined) {
      trimmedUan = uan.trim();
      if (!isPermanent && trimmedUan !== '') {
        return res.status(400).json({
          success: false,
          message: `UAN is only applicable for Permanent employees (current status: ${effectiveEmploymentStatus}).`,
        });
      }
    }

    // Persist salary master fields on Employee (for current/future months; on previous months store per-month override
    // so editing a locked/previous month does not overwrite newer salary master changes, except populating missing basicPay=0)
    const effectiveBasicPay = grossSalary !== undefined ? grossSalary : basicPay;
    let employeeModified = false;
    if (effectiveBasicPay !== undefined) {
      const roundedBasic = roundUpRupee(effectiveBasicPay);
      if (!isPrevMonth || !(Number(employee.basicPay) > 0)) {
        employee.basicPay = roundedBasic;
        employee.payPerDay = roundUpRupee(roundedBasic / PAY_PER_DAY_DIVISOR);
        employeeModified = true;
      }
    }
    if (uan !== undefined) {
      if (!isPrevMonth || !employee.uan) {
        employee.uan = trimmedUan;
        employeeModified = true;
      }
    }
    if (salarySlab !== undefined) {
      if (!isPrevMonth || !employee.salarySlab) {
        employee.salarySlab = salarySlab;
        employeeModified = true;
        if (employee.userId) {
          const User = require('../../../../models/User');
          await User.updateOne({ _id: employee.userId._id || employee.userId }, { $set: { salarySlab } }).catch(() => {});
        }
      }
    }
    if (employeeModified) {
      await employee.save();
    }

    // Persist monthly manual inputs in PayrollEntry
    const hasMonthlyChange =
      leaves !== undefined ||
      lateDeductionOverride !== undefined ||
      halfDayDeductionOverride !== undefined ||
      otherDeduction !== undefined ||
      pf !== undefined ||
      esic !== undefined ||
      pt !== undefined ||
      ptOverride !== undefined ||
      statutoryTotalOverride !== undefined ||
      retentionOverride !== undefined ||
      advance !== undefined ||
      loan !== undefined ||
      incentive !== undefined ||
      salaryOnHold !== undefined ||
      salarySlab !== undefined ||
      basicSalary !== undefined ||
      da !== undefined ||
      basicDA !== undefined ||
      hra !== undefined ||
      washingAllowance !== undefined ||
      otherAllowance !== undefined ||
      verified !== undefined ||
      (isPrevMonth && (effectiveBasicPay !== undefined || uan !== undefined));

    if (hasMonthlyChange) {
      const setFields = {
        updatedBy: req.user?._id || req.user?.id || null,
      };
      if (isPrevMonth && effectiveBasicPay !== undefined) {
        setFields.basicPayOverride = roundUpRupee(effectiveBasicPay);
      }
      if (isPrevMonth && uan !== undefined) {
        setFields.uanOverride = trimmedUan;
      }
      if (leaves !== undefined) {
        setFields.leaves = leaves === null ? null : Math.max(0, Math.floor(leaves));
      }
      if (lateDeductionOverride !== undefined) {
        setFields.lateDeductionOverride =
          lateDeductionOverride === null ? null : Math.round(lateDeductionOverride);
      }
      if (halfDayDeductionOverride !== undefined) {
        setFields.halfDayDeductionOverride =
          halfDayDeductionOverride === null ? null : Math.round(halfDayDeductionOverride);
      }
      if (otherDeduction !== undefined) {
        setFields.otherDeduction = otherDeduction > 0 ? roundUpRupee(otherDeduction) : 0;
      }
      if (pf !== undefined) {
        const nextPf = pf > 0 ? roundUpRupee(pf) : 0;
        setFields.pf = nextPf;
        // PF and Retention are mutually exclusive: when PF is entered, clear retention override so retention = 0
        if (nextPf > 0) {
          setFields.retentionOverride = null;
        }
      }
      if (esic !== undefined) {
        setFields.esic = esic > 0 ? roundUpRupee(esic) : 0;
      }
      if (pt !== undefined) {
        const nextPt = pt > 0 ? roundUpRupee(pt) : 0;
        setFields.pt = nextPt;
        setFields.ptOverride = nextPt;
      }
      if (ptOverride !== undefined) {
        setFields.ptOverride =
          ptOverride === null ? null : ptOverride > 0 ? roundUpRupee(ptOverride) : 0;
      }
      if (statutoryTotalOverride !== undefined) {
        setFields.statutoryTotalOverride =
          statutoryTotalOverride === null ? null : roundUpRupee(statutoryTotalOverride);
      }
      if (retentionOverride !== undefined) {
        if (retentionOverride === null) {
          setFields.retentionOverride = null;
        } else {
          const nextRet = retentionOverride > 0 ? roundUpRupee(retentionOverride) : 0;
          setFields.retentionOverride = nextRet;
          // PF and Retention are mutually exclusive: when Retention > 0 is entered, clear PF
          if (nextRet > 0) {
            setFields.pf = 0;
          }
        }
      }
      if (advance !== undefined) {
        setFields.advance = advance > 0 ? roundUpRupee(advance) : 0;
      }
      if (loan !== undefined) {
        setFields.loan = loan > 0 ? roundUpRupee(loan) : 0;
      }
      if (incentive !== undefined) {
        setFields.incentive = incentive > 0 ? roundUpRupee(incentive) : 0;
      }
      if (salaryOnHold !== undefined) {
        setFields.salaryOnHold = Boolean(salaryOnHold);
      }
      if (salarySlab !== undefined) {
        setFields.salarySlabOverride = salarySlab;
      }
      if (basicSalary !== undefined) {
        setFields.basicSalary = isPermanent && basicSalary > 0 ? roundUpRupee(basicSalary) : 0;
      }
      if (da !== undefined) {
        setFields.da = isPermanent && da > 0 ? roundUpRupee(da) : 0;
      }
      if (basicDA !== undefined) {
        setFields.basicDA = isPermanent && basicDA > 0 ? roundUpRupee(basicDA) : 0;
      }
      if (hra !== undefined) {
        setFields.hra = isPermanent && hra > 0 ? roundUpRupee(hra) : 0;
      }
      if (washingAllowance !== undefined) {
        setFields.washingAllowance = isPermanent && washingAllowance > 0 ? roundUpRupee(washingAllowance) : 0;
      }
      if (otherAllowance !== undefined) {
        setFields.otherAllowance = isPermanent && otherAllowance > 0 ? roundUpRupee(otherAllowance) : 0;
      }
      if (verified !== undefined) {
        setFields.verified = Boolean(verified);
        if (!verified) {
          // Preserve historical basicPay, UAN & employmentStatus from the locked snapshot
          // so unverifying a previous-month row never jumps to next month's Employee master values
          if (isPrevMonth && existingEntry?.lockedSnapshot) {
            if (
              effectiveBasicPay === undefined &&
              (existingEntry.basicPayOverride === null || existingEntry.basicPayOverride === undefined) &&
              existingEntry.lockedSnapshot.basicPay !== undefined
            ) {
              setFields.basicPayOverride = roundUpRupee(existingEntry.lockedSnapshot.basicPay);
            }
            if (
              uan === undefined &&
              (existingEntry.uanOverride === null || existingEntry.uanOverride === undefined) &&
              existingEntry.lockedSnapshot.uan !== undefined
            ) {
              setFields.uanOverride = String(existingEntry.lockedSnapshot.uan || '');
            }
            if (
              !existingEntry.employmentStatusOverride &&
              existingEntry.lockedSnapshot.employmentStatus
            ) {
              setFields.employmentStatusOverride = existingEntry.lockedSnapshot.employmentStatus;
            }
          }
          setFields.locked = false;
          setFields.lockedAt = null;
          setFields.lockedBy = null;
          setFields.lockedSnapshot = null;
        }
      }

      await PayrollEntry.findOneAndUpdate(
        {
          companyId,
          employee: employee._id,
          month,
          year,
        },
        {
          $set: setFields,
          $setOnInsert: {
            companyId,
            employee: employee._id,
            month,
            year,
          },
        },
        {
          upsert: true,
          new: true,
          runValidators: true,
        }
      );

      if (verified === true) {
        try {
          await closeCompletedLoansForVerifiedPayroll({
            req,
            companyId,
            employee,
            month,
            year,
          });
        } catch (closureErr) {
          console.error('[Payroll] Loan closure check failed:', closureErr.message);
        }
      }
    }

    const willBeVerified =
      verified !== undefined ? Boolean(verified) : Boolean(existingEntry?.verified);
    const shouldRecalcFromSnapshot = Boolean(
      isPrevMonth && existingEntry?.lockedSnapshot && willBeVerified
    );

    const updatedRow = await recalculateSingleRow({
      companyId,
      employeeId: employee._id,
      month,
      year,
      recalculateFromSnapshot: shouldRecalcFromSnapshot,
    });

    // Whenever a row is verified (either newly verified or confirmed-edited while verified),
    // freeze/refresh its lockedSnapshot so future policies or master changes never alter it.
    if (updatedRow && willBeVerified) {
      const lockTimestamp = existingEntry?.lockedAt || new Date();
      await PayrollEntry.updateOne(
        { companyId, employee: employee._id, month, year },
        {
          $set: {
            locked: isPrevMonth,
            lockedAt: lockTimestamp,
            lockedBy: existingEntry?.lockedBy || req.user?._id || req.user?.id || null,
            lockedSnapshot: extractRowSnapshot(updatedRow),
          },
        }
      );
      updatedRow.locked = isPrevMonth;
      updatedRow.lockedAt = lockTimestamp;
    }

    return res.status(200).json({
      success: true,
      data: updatedRow,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to update payroll entry.',
    });
  }
};

/**
 * GET /api/payroll/export?month=<1-12>&year=<yyyy>
 */
exports.exportPayroll = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company context is required. Please select a company.',
      });
    }

    const parsed = monthYearQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => i.message).join('; ');
      return res.status(400).json({
        success: false,
        message: `Invalid month or year: ${msg}`,
      });
    }

    const { month, year } = parsed.data;
    const { rows, totals, settings } = await getPayrollData({ companyId, month, year });

    const unverifiedCount = rows.filter((r) => !r.verified).length;
    if (rows.length > 0 && unverifiedCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Please verify all employees before exporting to Excel (${rows.length - unverifiedCount}/${rows.length} verified).`,
      });
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'TruAttendance HRMS';
    const monthPadded = String(month).padStart(2, '0');
    const sheet = workbook.addWorksheet(`Payroll ${year}-${monthPadded}`, {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 2 }],
    });

    const topHeaders = [
      'Serial Number',
      'Employee ID',
      'Name',
      'Designation',
      'Department',
      'Date of Joining',
      'UAN No.',
      'Gross Salary',
      'Days of Month',
      'Sunday',
      'Working Days',
      'Pay Per Day',
      'Total',
      'Leaves',
      'Half Days',
      'Late Marks',
      'Deduction',
      '',
      '',
      '',
      'Net Pay',
      'Basic Salary',
      'DA',
      'Allowance',
      '',
      '',
      'Statutory',
      '',
      '',
      '',
      'Final Pay',
      'Retention',
      'Advance',
      'Loan',
      '',
      'Incentive',
      'Bank Pay',
      'Hold / Release',
      'Salary Slab',
      'Bank Details',
    ];

    const subHeaders = [
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      'Leave',
      'Half Day',
      'Late Marks',
      'Other',
      '',
      '',
      '',
      'HRA',
      'Washing Allowance',
      'Other Allowance',
      'PF',
      'ESIC',
      'PT',
      'Total',
      '',
      '',
      '',
      'EMI',
      'Deferment',
      '',
      '',
      '',
      '',
      '',
    ];

    sheet.addRow(topHeaders);
    sheet.addRow(subHeaders);

    // Merge vertical headers for non-grouped columns and horizontal headers for Deduction, Allowance, Statutory & Loan
    for (let col = 1; col <= 16; col += 1) {
      sheet.mergeCells(1, col, 2, col);
    }
    sheet.mergeCells(1, 17, 1, 20); // Deduction -> Leave + Half Day + Late Marks + Other
    sheet.mergeCells(1, 21, 2, 21); // Net Pay
    sheet.mergeCells(1, 22, 2, 22); // Basic Salary
    sheet.mergeCells(1, 23, 2, 23); // DA
    sheet.mergeCells(1, 24, 1, 26); // Allowance -> HRA + Washing Allowance + Other Allowance
    sheet.mergeCells(1, 27, 1, 30); // Statutory -> PF + ESIC + PT + Total
    for (let col = 31; col <= 33; col += 1) {
      sheet.mergeCells(1, col, 2, col); // Final Pay, Retention, Advance
    }
    sheet.mergeCells(1, 34, 1, 35); // Loan -> EMI + Deferment
    sheet.mergeCells(1, 36, 2, 36); // Incentive
    sheet.mergeCells(1, 37, 2, 37); // Bank Pay
    sheet.mergeCells(1, 38, 2, 38); // Hold / Release
    sheet.mergeCells(1, 39, 2, 39); // Salary Slab
    sheet.mergeCells(1, 40, 2, 40); // Bank Details

    const headerBorder = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };

    [1, 2].forEach((rowNum) => {
      const r = sheet.getRow(rowNum);
      r.height = 22;
      r.eachCell({ includeEmpty: true }, (cell) => {
        cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF1F5F9' },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = headerBorder;
      });
    });

    // Data rows
    const lateStartTime = settings?.lateStartTime || '09:30';
    const halfDayTime = settings?.halfDayTime || '10:30';

    rows.forEach((row, idx) => {
      // Leaves cell with UI breakdown details (full-day leaves & absents only; half-days are in Half Day column)
      const bd = row.leaveBreakdown || {};
      const appDays = Number(bd.approvedLeaveDays) || 0;
      const paidDays = Number(bd.paidLeaveDays) || 0;
      const paidHalfDays = Number(bd.paidHalfDays) || 0;
      const uninfDays = Number(bd.uninformedAbsentDays) || 0;
      const rejDays = Number(bd.rejectedLeaveAbsentDays) || 0;
      const s1 = row.halfDayLeaves?.session1 ?? 0;
      const s2 = row.halfDayLeaves?.session2 ?? 0;
      const leaveDetails = [];
      if (paidDays > 0) leaveDetails.push(`${paidDays} Paid (No Deduction)`);
      if (appDays > 0) leaveDetails.push(`${appDays} Unpaid Approved`);
      if (uninfDays > 0) leaveDetails.push(`${uninfDays} Absent (No Leave)`);
      if (rejDays > 0) leaveDetails.push(`${rejDays} Rejected (Still Absent)`);
      const leavesCellValue =
        leaveDetails.length > 0 ? `${row.leaves}\n${leaveDetails.join('\n')}` : row.leaves;

      // Half Days cell with UI breakdown details (unpaid approved half-day leaves + late half-days)
      const lateHalf = row.lateCounts?.halfDays ?? 0;
      const extraHalf = row.extraLeaveHalfDays ?? 0;
      const displayedHalfDays =
        row.totalHalfDays ??
        (lateHalf + (row.halfDayLeaves?.total ?? 0) + extraHalf);
      const halfDayDetails = [];
      if (lateHalf > 0) halfDayDetails.push(`${lateHalf} Late Half Day`);
      if (s1 > 0) halfDayDetails.push(`${s1} (1st Shift Leave)`);
      if (s2 > 0) halfDayDetails.push(`${s2} (2nd Shift Leave)`);
      if (paidHalfDays > 0) halfDayDetails.push(`${paidHalfDays} Paid Half Day (No Deduction)`);
      if (extraHalf > 0) halfDayDetails.push(`${extraHalf} (0.5 Leave)`);
      const halfDaysCellValue =
        halfDayDetails.length > 0
          ? `${displayedHalfDays}\n${halfDayDetails.join('\n')}`
          : displayedHalfDays;

      // Late Marks cell with UI breakdown details (backend Attendance status)
      const flatDays = row.lateCounts?.flatDays ?? 0;
      const lateMarkDetails = [];
      if (flatDays > 0) lateMarkDetails.push(`${flatDays} Late`);
      const lateMarksCellValue =
        lateMarkDetails.length > 0
          ? `${flatDays}\n${lateMarkDetails.join('\n')}`
          : 0;

      const isPermRow = String(row.employmentStatus || '').trim().toLowerCase() === 'permanent';
      const salBank = row.bankDetails?.salary || {};
      const perBank = row.bankDetails?.personal || {};
      const activeBank = isPermRow && (salBank.accountNumber || salBank.bankName)
        ? { label: 'Salary', ...salBank }
        : (perBank.accountNumber || perBank.bankName ? { label: 'Personal', ...perBank } : null);
      const bankCellText = activeBank
        ? `${activeBank.label}: ${activeBank.bankName || '-'} | A/C ${activeBank.accountNumber || '-'} | IFSC ${activeBank.ifscCode || '-'}`
        : '-';

      const dataRow = sheet.addRow([
        idx + 1,
        row.employeeId || '',
        row.name || '',
        row.designation || '',
        row.department || '',
        formatDateDDMMYYYY(row.dateOfJoining),
        String(row.employmentStatus || '').toLowerCase() === 'permanent'
          ? (row.uan ? String(row.uan) : '-')
          : '-',
        row.basicPay,
        row.daysOfMonth,
        row.sunday,
        row.workingDays,
        row.payPerDay,
        row.total,
        leavesCellValue,
        halfDaysCellValue,
        lateMarksCellValue,
        row.leaveDeduction,
        row.halfDayDeduction ?? 0,
        row.lateDeduction,
        row.otherDeduction ?? 0,
        row.netPay,
        row.basicSalary ?? 0,
        row.da ?? 0,
        row.hra ?? 0,
        row.washingAllowance ?? 0,
        row.otherAllowance ?? 0,
        row.pf ?? 0,
        row.esic ?? 0,
        row.pt ?? 0,
        row.statutoryTotal ?? 0,
        row.finalPay ?? 0,
        row.retention ?? 0,
        row.advance ?? 0,
        row.loan ?? 0,
        row.loanDeferment ?? 0,
        row.incentive ?? 0,
        row.bankPay ?? 0,
        row.salaryOnHold ? 'On Hold' : 'Released',
        row.salarySlab || '-',
        bankCellText,
      ]);

      const maxLines = Math.max(
        1,
        leaveDetails.length > 0 ? leaveDetails.length + 1 : 1,
        halfDayDetails.length > 0 ? halfDayDetails.length + 1 : 1,
        lateMarkDetails.length > 0 ? lateMarkDetails.length + 1 : 1
      );
      if (maxLines > 1) {
        dataRow.height = maxLines * 15 + 6;
      }

      dataRow.getCell(1).numFmt = '0';
      dataRow.getCell(8).numFmt = '#,##0';
      dataRow.getCell(9).numFmt = '0';
      dataRow.getCell(10).numFmt = '0';
      dataRow.getCell(11).numFmt = '0';
      dataRow.getCell(12).numFmt = '#,##0';
      dataRow.getCell(13).numFmt = '#,##0';
      if (typeof leavesCellValue === 'number') dataRow.getCell(14).numFmt = '0';
      if (typeof halfDaysCellValue === 'number') dataRow.getCell(15).numFmt = '0';
      if (typeof lateMarksCellValue === 'number') dataRow.getCell(16).numFmt = '0';
      [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36].forEach((colIdx) => {
        dataRow.getCell(colIdx).numFmt = '#,##0';
      });

      if (row.netPay < 0) {
        dataRow.getCell(21).font = { bold: true, color: { argb: 'FFDC2626' } };
      }
      if ((row.finalPay ?? 0) < 0) {
        dataRow.getCell(30).font = { bold: true, color: { argb: 'FFDC2626' } };
      }
      if ((row.bankPay ?? 0) < 0) {
        dataRow.getCell(36).font = { bold: true, color: { argb: 'FFDC2626' } };
      }

      dataRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cell.border = headerBorder;
        if ([8, 12, 13, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36].includes(colNumber)) {
          cell.alignment = { vertical: 'middle', horizontal: 'right' };
        } else if ([14, 15, 16, 37, 38].includes(colNumber)) {
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        } else if ([1, 6, 9, 10, 11].includes(colNumber)) {
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'left' };
        }
      });
    });

    // Totals row
    const totalsRow = sheet.addRow([
      '',
      '',
      'Total',
      '',
      '',
      '',
      '',
      totals.basicPay,
      '',
      '',
      '',
      '',
      totals.total,
      '',
      '',
      '',
      totals.leaveDeduction,
      totals.halfDayDeduction ?? 0,
      totals.lateDeduction,
      totals.otherDeduction ?? 0,
      totals.netPay,
      totals.basicSalary ?? 0,
      totals.da ?? 0,
      totals.hra ?? 0,
      totals.washingAllowance ?? 0,
      totals.otherAllowance ?? 0,
      totals.pf ?? 0,
      totals.esic ?? 0,
      totals.pt ?? 0,
      totals.statutoryTotal ?? 0,
      totals.finalPay ?? 0,
      totals.retention ?? 0,
      totals.advance ?? 0,
      totals.loan ?? 0,
      totals.loanDeferment ?? 0,
      totals.incentive ?? 0,
      totals.bankPay ?? 0,
      '',
      '',
      '',
    ]);

    totalsRow.height = 24;
    const currencyTotalCols = [8, 13, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36];
    currencyTotalCols.forEach((colIdx) => {
      totalsRow.getCell(colIdx).numFmt = '#,##0';
    });
    totalsRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      const isNegativeHighlight =
        (colNumber === 21 && totals.netPay < 0) ||
        (colNumber === 30 && (totals.finalPay ?? 0) < 0) ||
        (colNumber === 36 && (totals.bankPay ?? 0) < 0);
      cell.font = {
        bold: true,
        size: 10,
        color: { argb: isNegativeHighlight ? 'FFDC2626' : 'FF0F172A' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE2E8F0' },
      };
      cell.border = headerBorder;
      if (currencyTotalCols.includes(colNumber)) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
    });

    // Column widths
    const widths = [
      10, 15, 24, 20, 18, 15, 16, 14, 14, 10, 14, 14, 14, 26, 24, 22, 14, 14, 14, 12, 15,
      14, 12, 18, 16, 12, 12, 12, 14, 15, 14, 14, 12, 14, 15,
    ];
    widths.forEach((w, i) => {
      sheet.getColumn(i + 1).width = w;
    });

    const filename = `Payroll_${year}-${monthPadded}.xlsx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    await workbook.xlsx.write(res);
    return res.end();
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to export payroll Excel.',
    });
  }
};

/**
 * POST/PUT/PATCH /api/payroll/settings
 * Updates CompanySetting.payroll (lateStartTime, halfDayTime, lateFlatAmount) for the caller's company.
 */
exports.updatePayrollSettings = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company context is required. Please select a company.',
      });
    }

    const toOptNum = (v) => (v !== undefined && v !== null && v !== '' ? Number(v) : undefined);

    const parsed = payrollSettingsSchema.safeParse({
      month: toOptNum(req.body?.month),
      year: toOptNum(req.body?.year),
      lateStartTime: req.body?.lateStartTime,
      halfDayTime: req.body?.halfDayTime,
      lateFlatAmount: toOptNum(req.body?.lateFlatAmount),
      allowedLateMarks: toOptNum(req.body?.allowedLateMarks),
      approvedLeaveMultiplier: toOptNum(req.body?.approvedLeaveMultiplier),
      uninformedAbsentMultiplier: toOptNum(req.body?.uninformedAbsentMultiplier),
      rejectedLeaveAbsentMultiplier: toOptNum(req.body?.rejectedLeaveAbsentMultiplier),
      retentionPercentage: toOptNum(req.body?.retentionPercentage),
    });

    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({
        success: false,
        message: `Validation error: ${msg}`,
      });
    }

    const {
      month: targetMonth,
      year: targetYear,
      lateStartTime,
      halfDayTime,
      lateFlatAmount,
      allowedLateMarks,
      approvedLeaveMultiplier,
      uninformedAbsentMultiplier,
      rejectedLeaveAbsentMultiplier,
      retentionPercentage,
    } = parsed.data;

    const now = new Date();
    const isTargetPrevMonth =
      targetMonth !== undefined &&
      targetYear !== undefined &&
      isPreviousMonth(targetYear, targetMonth, now);

    if (isTargetPrevMonth && !isSuperOrCompanyAdmin(req.user)) {
      return res.status(403).json({
        success: false,
        message:
          'Forbidden: Previous month payroll rules can only be changed by Super Admin or Company Admin.',
      });
    }

    const existingSetting = await CompanySetting.findOne({ companyId }).lean();
    const history = await ensurePayrollPolicyHistory(companyId, existingSetting, now);
    const nowIST = getCurrentISTYearMonth(now);

    if (isTargetPrevMonth) {
      const { settings: targetCur } = resolvePayrollSettingsForMonth(
        history,
        existingSetting?.payroll || {},
        targetYear,
        targetMonth
      );
      const targetPolicy = {
        effectiveFromYear: targetYear,
        effectiveFromMonth: targetMonth,
        lateStartTime: lateStartTime !== undefined ? lateStartTime : (targetCur.lateStartTime || '09:30'),
        halfDayTime: halfDayTime !== undefined ? halfDayTime : (targetCur.halfDayTime || '10:30'),
        lateFlatAmount: lateFlatAmount !== undefined ? Math.round(lateFlatAmount) : (targetCur.lateFlatAmount ?? 300),
        allowedLateMarks: allowedLateMarks !== undefined ? Math.floor(allowedLateMarks) : (targetCur.allowedLateMarks ?? 0),
        approvedLeaveMultiplier:
          approvedLeaveMultiplier !== undefined
            ? Math.round(approvedLeaveMultiplier * 100) / 100
            : (targetCur.approvedLeaveMultiplier ?? 1),
        uninformedAbsentMultiplier:
          uninformedAbsentMultiplier !== undefined
            ? Math.round(uninformedAbsentMultiplier * 100) / 100
            : (targetCur.uninformedAbsentMultiplier ?? 2),
        rejectedLeaveAbsentMultiplier:
          rejectedLeaveAbsentMultiplier !== undefined
            ? Math.round(rejectedLeaveAbsentMultiplier * 100) / 100
            : (targetCur.rejectedLeaveAbsentMultiplier ?? 2.5),
        retentionPercentage:
          retentionPercentage !== undefined
            ? Math.round(retentionPercentage * 100) / 100
            : (targetCur.retentionPercentage ?? (compareYearMonth(targetYear, targetMonth, 2026, 12) < 0 ? 5 : 10)),
        enableSundayWorkPay: Boolean(targetCur.enableSundayWorkPay),
        enableBreakDeduction: Boolean(targetCur.enableBreakDeduction),
        enableSameDayLeavePenalty: Boolean(targetCur.enableSameDayLeavePenalty),
        enableHolidayPolicyFilter: Boolean(targetCur.enableHolidayPolicyFilter),
        useLiveLeaveTypePaidFlag: Boolean(targetCur.useLiveLeaveTypePaidFlag),
        updatedAt: now,
        updatedBy: req.user?._id || req.user?.id || null,
      };

      const nextYM =
        targetMonth === 12
          ? { year: targetYear + 1, month: 1 }
          : { year: targetYear, month: targetMonth + 1 };
      const hasNextEntry = history.some(
        (h) => compareYearMonth(h.effectiveFromYear, h.effectiveFromMonth, nextYM.year, nextYM.month) === 0
      );

      const nextHistory = history.filter(
        (h) => compareYearMonth(h.effectiveFromYear, h.effectiveFromMonth, targetYear, targetMonth) !== 0
      );
      // Preserve the following month's existing rules so this previous-month change never spills forward
      if (!hasNextEntry) {
        const { settings: nextCur } = resolvePayrollSettingsForMonth(
          history,
          existingSetting?.payroll || {},
          nextYM.year,
          nextYM.month
        );
        nextHistory.push({
          effectiveFromYear: nextYM.year,
          effectiveFromMonth: nextYM.month,
          ...nextCur,
          updatedAt: now,
          updatedBy: req.user?._id || req.user?.id || null,
        });
      }
      nextHistory.push(targetPolicy);
      nextHistory.sort((a, b) =>
        compareYearMonth(a.effectiveFromYear, a.effectiveFromMonth, b.effectiveFromYear, b.effectiveFromMonth)
      );

      await CompanySetting.findOneAndUpdate(
        { companyId },
        {
          $set: {
            updatedAt: now,
            'payroll.policyHistory': nextHistory,
          },
          $setOnInsert: {
            companyId,
          },
        },
        {
          upsert: true,
          new: true,
          runValidators: true,
        }
      ).lean();

      return res.status(200).json({
        success: true,
        data: {
          lateStartTime: targetPolicy.lateStartTime,
          halfDayTime: targetPolicy.halfDayTime,
          lateFlatAmount: targetPolicy.lateFlatAmount,
          allowedLateMarks: targetPolicy.allowedLateMarks,
          approvedLeaveMultiplier: targetPolicy.approvedLeaveMultiplier,
          uninformedAbsentMultiplier: targetPolicy.uninformedAbsentMultiplier,
          rejectedLeaveAbsentMultiplier: targetPolicy.rejectedLeaveAbsentMultiplier,
          retentionPercentage: targetPolicy.retentionPercentage,
          effectiveFrom: { year: targetYear, month: targetMonth },
        },
      });
    }

    const cur = existingSetting?.payroll || {};
    const nextPolicy = {
      effectiveFromYear: nowIST.year,
      effectiveFromMonth: nowIST.month,
      lateStartTime: lateStartTime !== undefined ? lateStartTime : (cur.lateStartTime || '09:30'),
      halfDayTime: halfDayTime !== undefined ? halfDayTime : (cur.halfDayTime || '10:30'),
      lateFlatAmount: lateFlatAmount !== undefined ? Math.round(lateFlatAmount) : (cur.lateFlatAmount ?? 300),
      allowedLateMarks: allowedLateMarks !== undefined ? Math.floor(allowedLateMarks) : (cur.allowedLateMarks ?? 2),
      approvedLeaveMultiplier:
        approvedLeaveMultiplier !== undefined
          ? Math.round(approvedLeaveMultiplier * 100) / 100
          : (cur.approvedLeaveMultiplier ?? 1),
      uninformedAbsentMultiplier:
        uninformedAbsentMultiplier !== undefined
          ? Math.round(uninformedAbsentMultiplier * 100) / 100
          : (cur.uninformedAbsentMultiplier ?? 2),
      rejectedLeaveAbsentMultiplier:
        rejectedLeaveAbsentMultiplier !== undefined
          ? Math.round(rejectedLeaveAbsentMultiplier * 100) / 100
          : (cur.rejectedLeaveAbsentMultiplier ?? 2.5),
      retentionPercentage:
        retentionPercentage !== undefined
          ? Math.round(retentionPercentage * 100) / 100
          : (cur.retentionPercentage ?? 10),
      enableSundayWorkPay: true,
      enableBreakDeduction: true,
      enableSameDayLeavePenalty: true,
      enableHolidayPolicyFilter: true,
      useLiveLeaveTypePaidFlag: true,
      updatedAt: now,
      updatedBy: req.user?._id || req.user?.id || null,
    };

    // Preserve all previous-month policy entries untouched; upsert only for current IST month onward
    const nextHistory = history.filter(
      (h) => compareYearMonth(h.effectiveFromYear, h.effectiveFromMonth, nowIST.year, nowIST.month) !== 0
    );
    nextHistory.push(nextPolicy);
    nextHistory.sort((a, b) =>
      compareYearMonth(a.effectiveFromYear, a.effectiveFromMonth, b.effectiveFromYear, b.effectiveFromMonth)
    );

    const setPayload = {
      updatedAt: now,
      'payroll.lateStartTime': nextPolicy.lateStartTime,
      'payroll.halfDayTime': nextPolicy.halfDayTime,
      'payroll.lateFlatAmount': nextPolicy.lateFlatAmount,
      'payroll.allowedLateMarks': nextPolicy.allowedLateMarks,
      'payroll.approvedLeaveMultiplier': nextPolicy.approvedLeaveMultiplier,
      'payroll.uninformedAbsentMultiplier': nextPolicy.uninformedAbsentMultiplier,
      'payroll.rejectedLeaveAbsentMultiplier': nextPolicy.rejectedLeaveAbsentMultiplier,
      'payroll.retentionPercentage': nextPolicy.retentionPercentage,
      'payroll.policyHistory': nextHistory,
    };

    const updated = await CompanySetting.findOneAndUpdate(
      { companyId },
      {
        $set: setPayload,
        $setOnInsert: {
          companyId,
        },
      },
      {
        upsert: true,
        new: true,
        runValidators: true,
      }
    ).lean();

    return res.status(200).json({
      success: true,
      data: {
        lateStartTime: updated?.payroll?.lateStartTime || '09:30',
        halfDayTime: updated?.payroll?.halfDayTime || '10:30',
        lateFlatAmount: updated?.payroll?.lateFlatAmount ?? 300,
        allowedLateMarks: updated?.payroll?.allowedLateMarks ?? 2,
        approvedLeaveMultiplier: updated?.payroll?.approvedLeaveMultiplier ?? 1,
        uninformedAbsentMultiplier: updated?.payroll?.uninformedAbsentMultiplier ?? 2,
        rejectedLeaveAbsentMultiplier: updated?.payroll?.rejectedLeaveAbsentMultiplier ?? 2.5,
        retentionPercentage: updated?.payroll?.retentionPercentage ?? 10,
        effectiveFrom: { year: nowIST.year, month: nowIST.month },
      },
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || 'Failed to update payroll late-mark settings.',
    });
  }
};

/**
 * GET /api/payroll/accounts/pending?month=<1-12>&year=<yyyy>
 * Returns HR-verified payroll rows for Accounts payment verification.
 */
exports.getAccountsPendingPayroll = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Accounts / Finance Admin can view payroll payments.',
      });
    }
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({
        success: false,
        message: 'Company context is required.',
      });
    }

    const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const month = req.query.month ? Number(req.query.month) : istNow.getUTCMonth() + 1;
    const year = req.query.year ? Number(req.query.year) : istNow.getUTCFullYear();
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year)) {
      return res.status(400).json({ success: false, message: 'Invalid month or year.' });
    }

    const { rows } = await getPayrollData({ companyId, month, year });
    const totalEmployees = rows.length;
    const verifiedCount = rows.filter((r) => Boolean(r.verified)).length;
    const allVerified = totalEmployees > 0 && verifiedCount === totalEmployees;

    if (!allVerified) {
      return res.json({
        success: true,
        month,
        year,
        data: [],
        pendingCount: 0,
        allVerified: false,
        verifiedCount,
        totalEmployees,
      });
    }

    const empIds = rows.map((r) => r.employeeObjectId).filter(Boolean);

    const entries = await PayrollEntry.find({
      companyId,
      employee: { $in: empIds },
      month,
      year,
    })
      .select('employee accountsPaid accountsPaidAt accountsPaymentProofUrl accountsPaymentRemark loanEmiDeducted')
      .lean();

    const entryByEmp = new Map(entries.map((e) => [String(e.employee), e]));
    const data = rows.map((r) => {
      const entry = entryByEmp.get(String(r.employeeObjectId)) || {};
      return {
        ...r,
        accountsPaid: Boolean(entry.accountsPaid),
        accountsPaidAt: entry.accountsPaidAt || null,
        accountsPaymentProofUrl: entry.accountsPaymentProofUrl || '',
        accountsPaymentRemark: entry.accountsPaymentRemark || '',
        loanEmiDeducted: entry.loanEmiDeducted ?? r.loan ?? 0,
      };
    });

    const pendingCount = data.filter((r) => !r.accountsPaid).length;
    return res.json({
      success: true,
      month,
      year,
      data,
      pendingCount,
      allVerified: true,
      verifiedCount,
      totalEmployees,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to fetch payroll payments.' });
  }
};

/**
 * POST /api/payroll/accounts/mark-paid
 * Accounts marks an HR-verified employee payroll row as Paid with screenshot,
 * and clears that month's loan EMI on the employee's active loan.
 */
exports.markPayrollEmployeePaid = async (req, res) => {
  try {
    if (!access.isAccounts(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Only Accounts / Finance Admin can mark payroll as paid.',
      });
    }
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Company context is required.' });
    }

    const { employeeObjectId, month, year, paymentProofUrl, paymentProof, remark } = req.body || {};
    if (!employeeObjectId || !mongoose.Types.ObjectId.isValid(String(employeeObjectId))) {
      return res.status(400).json({ success: false, message: 'Valid employeeObjectId is required.' });
    }
    const m = Number(month);
    const y = Number(year);
    if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y)) {
      return res.status(400).json({ success: false, message: 'Valid month and year are required.' });
    }

    const proofUrl = String(paymentProofUrl || paymentProof?.url || '').trim();
    if (!proofUrl) {
      return res.status(422).json({ success: false, message: 'Payment screenshot is required.' });
    }
    const cleanRemark = String(remark || '').trim().slice(0, 500);
    if (cleanRemark.length < 3) {
      return res.status(422).json({ success: false, message: 'Payment remark is required (at least 3 characters).' });
    }

    const employee = await Employee.findOne({ _id: employeeObjectId, companyId }).lean();
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee not found.' });
    }

    const { rows: allMonthRows } = await getPayrollData({ companyId, month: m, year: y });
    const allMonthVerified =
      allMonthRows.length > 0 && allMonthRows.every((r) => Boolean(r.verified));
    if (!allMonthVerified) {
      return res.status(409).json({
        success: false,
        message: 'All employees in payroll must be verified by HR before Accounts can mark payments.',
      });
    }

    const entry = await PayrollEntry.findOne({
      companyId,
      employee: employee._id,
      month: m,
      year: y,
    });
    if (!entry || !entry.verified) {
      return res.status(409).json({
        success: false,
        message: 'Payroll must be verified by HR before Accounts can mark it as paid.',
      });
    }
    if (entry.salaryOnHold) {
      return res.status(409).json({
        success: false,
        message: 'Salary for this employee is currently On Hold by HR. Release it before marking as paid.',
      });
    }
    if (entry.accountsPaid) {
      return res.status(409).json({
        success: false,
        message: 'Payroll for this employee and month is already marked Paid.',
      });
    }

    const row = await recalculateSingleRow({
      companyId,
      employeeId: employee._id,
      month: m,
      year: y,
    });

    const now = new Date();
    entry.accountsPaid = true;
    entry.accountsPaidAt = now;
    entry.accountsPaidBy = req.user._id;
    entry.accountsPaymentProofUrl = proofUrl;
    entry.accountsPaymentProof = {
      name: String(paymentProof?.name || 'Payroll Payment Screenshot').trim(),
      url: proofUrl,
      type: String(paymentProof?.type || '').trim(),
      size: Number(paymentProof?.size) || 0,
    };
    entry.accountsPaymentRemark = cleanRemark;
    entry.loanEmiDeducted = Math.round(Number(row?.loan) || 0);
    await entry.save();

    // Record EMI clearance / insufficient-salary carry-forward & auto-close completed loans
    await recordPaidLoanInstallmentForPayroll({
      req,
      companyId,
      employee,
      month: m,
      year: y,
      loanAmount: entry.loanEmiDeducted,
      insufficientSalaryForLoan: Boolean(row?.insufficientSalaryForLoan),
      carriedForwardLoanEmi: Number(row?.carriedForwardLoanEmi) || 0,
      payrollEntryId: entry._id,
      paidAt: now,
      paidBy: req.user._id,
      proofUrl,
    });

    return res.json({
      success: true,
      message: `Salary marked Paid for ${employee.name} for ${m}/${y}.`,
      data: {
        employeeObjectId: employee._id,
        accountsPaid: true,
        accountsPaidAt: now,
        accountsPaymentProofUrl: proofUrl,
        accountsPaymentRemark: cleanRemark,
        loanEmiDeducted: entry.loanEmiDeducted,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to mark payroll paid.' });
  }
};

const payslipTargetSchema = z.object({
  employeeObjectId: z
    .string({ required_error: 'employeeObjectId is required' })
    .trim()
    .refine((v) => mongoose.Types.ObjectId.isValid(v), 'Invalid employeeObjectId'),
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(1970).max(2100),
});

/**
 * POST /api/payroll/payslip/generate
 * Marks an employee's payslip as generated (only allowed once Accounts has marked Paid)
 * and returns the view-only payslip payload + updated row.
 */
exports.generatePayslip = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Unable to determine company for request.' });
    }

    const parsed = payslipTargetSchema.safeParse(req.body || {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({ success: false, message: msg });
    }

    const { employeeObjectId, month, year } = parsed.data;
    const employee = await Employee.findOne({ _id: employeeObjectId, companyId }).lean();
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee not found in this company.' });
    }

    const entry = await PayrollEntry.findOne({
      companyId,
      employee: employee._id,
      month,
      year,
    });

    if (!entry || !entry.accountsPaid) {
      return res.status(409).json({
        success: false,
        message: 'Payslip can only be generated after Accounts marks this salary as Paid.',
      });
    }

    if (!entry.payslipGenerated) {
      entry.payslipGenerated = true;
      entry.payslipGeneratedAt = new Date();
      entry.payslipGeneratedBy = req.user?._id || req.user?.id || null;
      await entry.save();
    }

    const [company, updatedRow] = await Promise.all([
      Company.findById(companyId).select('name companyName legalName').lean(),
      recalculateSingleRow({ companyId, employeeId: employee._id, month, year }),
    ]);

    if (!updatedRow) {
      return res.status(404).json({ success: false, message: 'Payroll row not found.' });
    }

    const payslip = buildPayslipData({ company, row: updatedRow, month, year });

    return res.status(200).json({
      success: true,
      data: {
        row: updatedRow,
        payslip,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to generate payslip.' });
  }
};

/**
 * GET /api/payroll/payslip/pdf?employeeObjectId=...&month=...&year=...
 * Streams the generated payslip as an A4 PDF download.
 */
exports.downloadPayslipPdf = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Unable to determine company for request.' });
    }

    const parsed = payslipTargetSchema.safeParse(req.query || {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({ success: false, message: msg });
    }

    const { employeeObjectId, month, year } = parsed.data;
    const employee = await Employee.findOne({ _id: employeeObjectId, companyId }).lean();
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee not found in this company.' });
    }

    const entry = await PayrollEntry.findOne({
      companyId,
      employee: employee._id,
      month,
      year,
    });

    if (!entry || !entry.accountsPaid) {
      return res.status(409).json({
        success: false,
        message: 'Payslip PDF is only available after Accounts marks this salary as Paid.',
      });
    }

    if (!entry.payslipGenerated) {
      entry.payslipGenerated = true;
      entry.payslipGeneratedAt = new Date();
      entry.payslipGeneratedBy = req.user?._id || req.user?.id || null;
      await entry.save();
    }

    const [company, row] = await Promise.all([
      Company.findById(companyId).select('name companyName legalName').lean(),
      recalculateSingleRow({ companyId, employeeId: employee._id, month, year }),
    ]);

    if (!row) {
      return res.status(404).json({ success: false, message: 'Payroll row not found.' });
    }

    const pdfBuffer = await generatePayslipPdfBuffer({ company, row, month, year });
    const empName =
      String(row.name || row.employeeId || 'Employee')
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'Employee';
    const period = formatPeriodLabel(month, year);
    const filename = `Payslip_${empName}_${period}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to generate payslip PDF.' });
  }
};

const bulkPayslipSchema = z.object({
  employeeObjectIds: z
    .array(
      z.string().trim().refine((v) => mongoose.Types.ObjectId.isValid(v), 'Invalid employeeObjectId')
    )
    .min(1, 'Select at least one paid employee'),
  month: z.coerce.number().int().min(1).max(12),
  year: z.coerce.number().int().min(1970).max(2100),
});

async function resolveBulkPaidPayslips({ companyId, employeeObjectIds, month, year, userId }) {
  const uniqueIds = [...new Set(employeeObjectIds.map(String))];
  const paidEntries = await PayrollEntry.find({
    companyId,
    employee: { $in: uniqueIds },
    month,
    year,
    accountsPaid: true,
  });

  if (!paidEntries.length) {
    return { errorStatus: 409, errorMessage: 'None of the selected employees have been marked Paid by Accounts.' };
  }

  const now = new Date();
  const toMarkIds = paidEntries.filter((e) => !e.payslipGenerated).map((e) => e._id);
  if (toMarkIds.length > 0) {
    await PayrollEntry.updateMany(
      { _id: { $in: toMarkIds } },
      { $set: { payslipGenerated: true, payslipGeneratedAt: now, payslipGeneratedBy: userId || null } }
    );
  }

  const paidEmpIdSet = new Set(paidEntries.map((e) => String(e.employee)));
  const orderedPaidIds = uniqueIds.filter((id) => paidEmpIdSet.has(id));

  const [company, payrollData] = await Promise.all([
    Company.findById(companyId).select('name companyName legalName').lean(),
    getPayrollData({ companyId, month, year }),
  ]);

  const rowMap = new Map((payrollData.rows || []).map((r) => [String(r.employeeObjectId), r]));
  const rows = orderedPaidIds.map((id) => rowMap.get(id)).filter(Boolean);
  if (!rows.length) {
    return { errorStatus: 404, errorMessage: 'Payroll rows not found for selected employees.' };
  }

  const payslips = rows.map((row) => buildPayslipData({ company, row, month, year }));
  return { company, rows, payslips };
}

/**
 * POST /api/payroll/payslip/bulk-generate
 * Marks selected Paid employees' payslips as generated and returns all updated rows & payslip payloads.
 */
exports.bulkGeneratePayslips = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Unable to determine company for request.' });
    }

    const parsed = bulkPayslipSchema.safeParse(req.body || {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({ success: false, message: msg });
    }

    const { employeeObjectIds, month, year } = parsed.data;
    const result = await resolveBulkPaidPayslips({
      companyId,
      employeeObjectIds,
      month,
      year,
      userId: req.user?._id || req.user?.id || null,
    });

    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    return res.status(200).json({
      success: true,
      data: {
        rows: result.rows,
        payslips: result.payslips,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to generate payslips.' });
  }
};

/**
 * POST /api/payroll/payslip/bulk-pdf
 * Generates and streams a single multi-page A4 PDF containing payslips for all selected Paid employees.
 */
exports.downloadBulkPayslipPdf = async (req, res) => {
  try {
    const companyId = resolveTenantCompany(req);
    if (!companyId) {
      return res.status(400).json({ success: false, message: 'Unable to determine company for request.' });
    }

    const parsed = bulkPayslipSchema.safeParse(req.body || {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      return res.status(400).json({ success: false, message: msg });
    }

    const { employeeObjectIds, month, year } = parsed.data;
    const result = await resolveBulkPaidPayslips({
      companyId,
      employeeObjectIds,
      month,
      year,
      userId: req.user?._id || req.user?.id || null,
    });

    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    const pdfBuffer = await generateBulkPayslipPdfBuffer({
      company: result.company,
      rows: result.rows,
      month,
      year,
    });
    const period = formatPeriodLabel(month, year);
    const filename = `Payslips_${period}_${result.rows.length}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Failed to download bulk payslip PDF.' });
  }
};
