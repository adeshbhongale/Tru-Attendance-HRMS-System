const mongoose = require('mongoose');
const User = require('../models/User');
const Employee = require('../models/Employee');
const AuditLog = require('../models/AuditLog');
const Attendance = require('../models/Attendance');
const Leave = require('../models/Leave');
const Department = require('../models/Department');
const Designation = require('../models/Designation');
const Shift = require('../models/Shift');
const Location = require('../models/Location');
const LeaveType = require('../models/LeaveType');
const Level = require('../models/Level');
const Grade = require('../models/Grade');
const LeaveBalance = require('../models/LeaveBalance');
const LeaveLedger = require('../models/LeaveLedger');
const Notification = require('../models/Notification');
const EmployeeNotification = require('../models/EmployeeNotification');
const { RawTrackingPoint, LiveEmployeeStatus, TrackingSession } = require('../models/Tracking');
const CustomerVisit = require('../models/CustomerVisit');

const { uploadProfileImage, uploadToCloudinary } = require('../config/cloudinary');
const { getStartOfDayIST } = require('../utils/timezone');
const CompanySetting = require('../models/CompanySetting');
const { generateRoleCode } = require('../middleware/rbac');
const trackingCache = require('../services/trackingCache');
const { resolveLeaveBenefitsEnabled } = require('../services/leaveBalanceService');

const VALID_EMPLOYMENT_STATUSES = {
    training: 'Training',
    probation: 'Probation',
    permanent: 'Permanent',
};

function normalizeEmploymentStatus(val, fallback = 'Training') {
    if (!val) return fallback;
    const key = String(val).trim().toLowerCase();
    return VALID_EMPLOYMENT_STATUSES[key] || fallback;
}

// @desc    Get all employees / users with dynamic RBAC filters
// @route   GET /api/employees
// @access  Private/Admin
exports.getEmployees = async (req, res, next) => {
    try {
        const { role, allDepartments, all, allCompanies, responsibility, limit, search } = req.query;
        const companyId = req.tenant?.companyId;
        const isSuperAdmin = (req.user && (req.user.role === 'super_admin' || req.user.role === 'superadmin')) || req.tenant?.isSuperAdmin;

        let filter = { status: { $in: ['active', 'ACTIVE'] } };

        // Enforce Company Tenant Scoping unless Super Admin requests all companies
        if (companyId && !(isSuperAdmin && (allCompanies === 'true' || all === 'true'))) {
            filter.$or = [{ companyId }, { company: companyId }];
        }

        // Handle role / approvers filtering dynamically
        if (role && role !== 'all' && !allDepartments && !all) {
            if (role === 'department_admin') {
                filter.$or = [
                    { role: 'department_admin' },
                    { role: 'admin' },
                    { role: 'super_admin' },
                    { departmentAdminType: 'management' },
                    { responsibilityCodes: 'MANAGEMENT_APPROVER' },
                    { roleLevel: { $lte: 2 } }
                ];
            } else {
                filter.role = role;
            }
        }

        if (responsibility) {
            filter.responsibilityCodes = responsibility;
        }

        if (search) {
            const searchRegex = new RegExp(search, 'i');
            filter.$or = [
                { name: searchRegex },
                { fullName: searchRegex },
                { email: searchRegex },
                { employeeId: searchRegex },
                { roleCode: searchRegex }
            ];
        }

        // Fast slim projection for cross-department dropdown pickers (mobile & material forms)
        if (allDepartments === 'true') {
            let slimQuery = User.find(filter)
                .select('_id name fullName firstName lastName email mobile employeeId employeeIdCode role roleCode roleLevel department departmentAdminType isTeamLead isActive status companyId company reportsTo reportingTo responsibilityCodes')
                .populate('department', 'name code')
                .sort('-createdAt')
                .lean();
            if (limit) {
                slimQuery = slimQuery.limit(Number(limit));
            }
            const slimEmployees = await slimQuery;
            const formatted = slimEmployees.map((emp) => ({
                ...emp,
                fullName: emp.fullName || emp.name || `${emp.firstName || ''} ${emp.lastName || ''}`.trim(),
            }));
            return res.status(200).json({
                success: true,
                count: formatted.length,
                data: formatted,
            });
        }

        let query = User.find(filter)
            .select('-password -resetPasswordToken -resetPasswordExpire')
            .populate('department', 'name code')
            .populate('shift')
            .populate('workingPlace')
            .populate('holidayPolicyId', 'name isDefault')
            .populate('company')
            .populate('levelRef')
            .populate('gradeRef')
            .populate('reportsTo', 'name fullName email role roleCode employeeId')
            .populate('responsibilities')
            .sort('-createdAt')
            .lean();

        if (limit) {
            query = query.limit(Number(limit));
        }

        const employees = await query;

        const now = new Date();
        const todayStart = getStartOfDayIST(now);
        const todayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);

        const [todayAttendance, leaveStats] = await Promise.all([
            Attendance.find({
                companyId,
                date: { $gte: todayStart, $lt: todayEnd },
                "punchIn.time": { $exists: true },
                "punchOut.time": { $exists: false }
            }).select('user').lean(),
            Leave.aggregate([
                { $match: { companyId, status: 'Approved' } },
                { $group: { _id: '$user', count: { $sum: 1 } } }
            ])
        ]);

        const onlineUserIds = new Set(todayAttendance.map(a => a.user.toString()));
        const leaveMap = leaveStats.reduce((acc, curr) => {
            acc[curr._id.toString()] = curr.count;
            return acc;
        }, {});

        const employeesWithStatus = employees.map(emp => ({
            ...emp,
            fullName: emp.fullName || emp.name,
            leaveBenefitsEnabled: resolveLeaveBenefitsEnabled(emp),
            isOnline: onlineUserIds.has(emp._id.toString()),
            approvedLeaves: leaveMap[emp._id.toString()] || 0
        }));

        res.status(200).json({
            success: true,
            count: employees.length,
            data: employeesWithStatus,
        });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

// @desc    Add employee
// @route   POST /api/employees
// @access  Private/Admin
exports.addEmployee = async (req, res, next) => {
    try {
        // Validation: At least one Department, Designation, Shift, Working Place, Leave Type must exist

        const targetCompanyId = req.tenant.companyId;
        const [deptCount, desigCount, shiftCount, locCount, leaveTypeCount] = await Promise.all([
            Department.countDocuments({ companyId: targetCompanyId }),
            Designation.countDocuments({ companyId: targetCompanyId }),
            Shift.countDocuments({ companyId: targetCompanyId }),
            Location.countDocuments({ companyId: targetCompanyId }),
            LeaveType.countDocuments({ companyId: targetCompanyId })
        ]);

        if (deptCount === 0 || desigCount === 0 || shiftCount === 0 || locCount === 0 || leaveTypeCount === 0) {
            return res.status(400).json({
                success: false,
                message: 'Please complete office setup (Departments, Designations, Shifts, Working Places, and Leave Types) before adding employees.'
            });
        }

        const { email, mobile, employeeId, employeeIdCode } = req.body;
        if (!mobile || !mobile.trim()) {
            return res.status(400).json({ success: false, message: 'Mobile number is required.' });
        }

        const requestedEmpId = (employeeIdCode || employeeId || '').trim().toUpperCase();
        if (requestedEmpId) {
            const dupEmpId = await User.findOne({
                companyId: targetCompanyId,
                employeeIdCode: requestedEmpId
            }).lean();
            if (dupEmpId) {
                return res.status(400).json({ success: false, message: `Employee ID "${requestedEmpId}" is already assigned to another employee.` });
            }
        }

        // Check uniqueness within company
        const existingUser = await User.findOne({
            companyId: targetCompanyId,
            $or: [{ email: email.toLowerCase() }, { mobile }]
        });
        if (existingUser) {
            const field = existingUser.email === email.toLowerCase() ? 'Email' : 'Mobile number';
            return res.status(400).json({ success: false, message: `${field} already exists in this company's records.` });
        }

        const { name, department, designation, shift, workingPlace, holidayPolicyId, gender, status, employmentStatus, payrollEnabled, leaveBenefitsEnabled, password, joiningDate, role, roleLevel, roleGrade, levelRef, gradeRef, reportsTo, approver, responsibilities, responsibilityCodes, dataScope, address, dob, bloodGroup, referenceName1, referenceNumber1, referenceName2, referenceNumber2, documents } = req.body;
        const normalizedEmploymentStatus = normalizeEmploymentStatus(employmentStatus, 'Training');
        const normalizedPayrollEnabled =
          payrollEnabled === undefined ? true : payrollEnabled === true || payrollEnabled === 'true';
        const hasExplicitLeaveBenefits =
          leaveBenefitsEnabled === true || leaveBenefitsEnabled === false ||
          leaveBenefitsEnabled === 'true' || leaveBenefitsEnabled === 'false';
        const normalizedLeaveBenefitsEnabled = hasExplicitLeaveBenefits
          ? (leaveBenefitsEnabled === true || leaveBenefitsEnabled === 'true')
          : null;
        const leaveBenefitsUpdatedAt = hasExplicitLeaveBenefits ? new Date() : null;

        // Cross-company manager validation
        if (reportsTo) {
            const managerUser = await User.findById(reportsTo);
            if (!managerUser) {
                return res.status(400).json({ success: false, message: 'Reporting manager not found.' });
            }
            const managerCompanyId = managerUser.companyId || managerUser.company;
            if (managerCompanyId && managerCompanyId.toString() !== targetCompanyId.toString()) {
                return res.status(400).json({ success: false, message: 'Reporting manager belongs to another company.' });
            }
        }

        let roleCode = req.body.roleCode ? req.body.roleCode.trim().toUpperCase() : null;
        let finalRoleLevel = roleLevel ? Number(roleLevel) : null;
        let finalLevelRef = levelRef || null;
        let levelDoc = null;

        if (finalRoleLevel) {
            levelDoc = await Level.findOne({ companyId: targetCompanyId, levelNumber: finalRoleLevel }).lean();
        }
        if (!levelDoc && finalLevelRef) {
            levelDoc = await Level.findOne({ _id: finalLevelRef, companyId: targetCompanyId }).lean();
        }

        if (levelDoc) {
            finalLevelRef = levelDoc._id;
            finalRoleLevel = levelDoc.levelNumber;
            if (!roleCode) {
                const settings = await CompanySetting.findOne({ companyId: targetCompanyId });
                const orgCode = settings?.orgCode || 'TC';
                const gradeDoc = gradeRef ? await Grade.findOne({ _id: gradeRef, companyId: targetCompanyId }).lean() : null;
                const gradeCode = gradeDoc?.code || roleGrade || 'a';
                let deptPrefix = null;
                if (department) {
                    const dept = await Department.findOne({ companyId: targetCompanyId, name: department });
                    deptPrefix = dept?.prefix || null;
                }
roleCode = await generateRoleCode(orgCode, levelDoc, gradeCode, deptPrefix, targetCompanyId);
            }
        }

        let parsedDocs = [];
        if (documents) {
            try {
                parsedDocs = typeof documents === 'string' ? JSON.parse(documents) : documents;
            } catch (e) {
                parsedDocs = [];
            }
        }

        const generatedEmployeeId = requestedEmpId || `EMP${Date.now().toString().slice(-4)}`;

        // Prevent privilege escalation to Global Super Admin by non-SuperAdmin callers
        const callerRoleLower = String(req.user?.role || '').toLowerCase();
        const callerRoleCodeUpper = String(req.user?.roleCode || '').toUpperCase();
        const callerIsSuperAdmin =
            req.user?.isSuperAdmin === true ||
            req.user?.scope === 'GLOBAL' ||
            ['superadmin', 'super_admin'].includes(callerRoleLower) ||
            callerRoleCodeUpper === 'TCSA1';
        const reqRoleLower = String(role || 'employee').toLowerCase();
        const reqRoleCodeUpper = String(roleCode || '').toUpperCase();
        if (!callerIsSuperAdmin && (['superadmin', 'super_admin'].includes(reqRoleLower) || ['TCSA1', 'SUPER_ADMIN'].includes(reqRoleCodeUpper))) {
            return res.status(403).json({ success: false, message: 'Only a Super Admin can create Super Admin accounts.' });
        }

        const employeeData = {
            companyId: targetCompanyId,
            company: targetCompanyId,
            employeeIdCode: generatedEmployeeId,
            name,
            email: email.toLowerCase(),
            mobile,
            department,
            designation,
            shift,
            workingPlace,
            holidayPolicyId: holidayPolicyId && holidayPolicyId !== 'default' ? holidayPolicyId : null,
            gender,
            status: status || 'ACTIVE',
            employmentStatus: normalizedEmploymentStatus,
            payrollEnabled: normalizedPayrollEnabled,
            leaveBenefitsEnabled: normalizedLeaveBenefitsEnabled,
            leaveBenefitsUpdatedAt,
            role: role || 'employee',
            roleLevel: finalRoleLevel || roleLevel || null,
            roleGrade: roleGrade || null,
            roleCode: roleCode,
            levelRef: finalLevelRef || levelRef || null,
            gradeRef: gradeRef || null,
            reportsTo: reportsTo || null,
            approver: approver || null,
            responsibilities: responsibilities || [],
            responsibilityCodes: responsibilityCodes || [],
            dataScope: dataScope || 'SELF',
            address: address || '',
            dob: dob ? new Date(dob) : null,
            bloodGroup: bloodGroup || '',
            referenceName1: referenceName1 || '',
            referenceNumber1: referenceNumber1 || '',
            referenceName2: referenceName2 || '',
            referenceNumber2: referenceNumber2 || '',
            documents: Array.isArray(parsedDocs) ? parsedDocs : []
        };

        if (joiningDate) {
            employeeData.joiningDate = new Date(joiningDate);
        }

        // Default password for each employee is strictly 'password123'.
        // Strictly prevent accidental browser autofill of HR Admin's or Company Admin's personal password.
        let finalEmployeePassword = 'password123';
        if (password && String(password).trim() && String(password).trim() !== 'password123') {
            const trimmedPass = String(password).trim();
            let isAutofilledAdminPass = false;
            try {
                const adminUsers = await User.find({
                    $or: [
                        { _id: req.user?._id },
                        { companyId: targetCompanyId, role: { $in: ['admin', 'company_admin', 'companyadmin', 'hr_admin', 'hr'] } },
                        { companyId: targetCompanyId, roleCode: { $in: ['ADMIN', 'COMPANY_ADMIN', 'COMPANYADMIN', 'TCCA1', 'HR_ADMIN'] } }
                    ]
                }).select('+password');

                for (const adm of adminUsers) {
                    if (adm.password && (await adm.matchPassword(trimmedPass))) {
                        isAutofilledAdminPass = true;
                        break;
                    }
                }
            } catch (_) {}

            if (!isAutofilledAdminPass) {
                finalEmployeePassword = trimmedPass;
            } else {
                finalEmployeePassword = 'password123';
            }
        }

        employeeData.password = finalEmployeePassword;

        const employee = await User.create(employeeData);

        // Also create HR Employee Record
        await Employee.create({
            companyId: targetCompanyId,
            employeeId: generatedEmployeeId,
            userId: employee._id,
            name,
            email: email.toLowerCase(),
            phone: mobile,
            reportingTo: reportsTo || null,
            joiningDate: joiningDate ? new Date(joiningDate) : new Date(),
            status: 'ACTIVE',
            employmentStatus: normalizedEmploymentStatus,
            payrollEnabled: normalizedPayrollEnabled,
            leaveBenefitsEnabled: normalizedLeaveBenefitsEnabled,
            leaveBenefitsUpdatedAt,
        }).catch(err => console.log('[Employee Record Warning]:', err.message));

        if (req.file) {
            const base64Image = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
            const uploadResult = await uploadProfileImage(base64Image, employee._id);
            if (uploadResult) {
                employee.profileImage = uploadResult.url;
                await employee.save();
            }
        }

        const populatedEmployee = await User.findById(employee._id)
            .populate('companyId', 'name companyName code companyCode')
            .lean();

        res.status(201).json({
            success: true,
            data: {
                ...employee.toObject(),
                companyCode: populatedEmployee?.companyId?.companyCode || populatedEmployee?.companyId?.code || '',
                companyId: populatedEmployee?.companyId || employee.companyId
            },
        });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

// @desc    Update employee
// @route   PUT /api/employees/:id
// @access  Private/Admin
exports.updateEmployee = async (req, res, next) => {
    try {
        const { email, mobile, password } = req.body;
        if (mobile !== undefined && (!mobile || !mobile.trim())) {
            return res.status(400).json({ success: false, message: 'Mobile number cannot be empty.' });
        }
        const checkOr = [];
        if (email && email.trim()) checkOr.push({ email: email.trim() });
        if (mobile && mobile.trim()) checkOr.push({ mobile: mobile.trim() });

        if (checkOr.length > 0) {
            const existingUser = await User.findOne({
                companyId: req.tenant.companyId,
                _id: { $ne: req.params.id },
                $or: checkOr
            });

            if (existingUser) {
                const field = (email && existingUser.email === email.trim()) ? 'Email' : 'Mobile number';
                return res.status(400).json({ success: false, message: `${field} already belongs to another staff member.` });
            }
        }

        const updCallerRole = String(req.user?.role || '').toLowerCase();
        const updCallerCode = String(req.user?.roleCode || '').toUpperCase();
        const updCallerIsSuperAdmin =
            req.user?.isSuperAdmin === true ||
            req.user?.scope === 'GLOBAL' ||
            ['superadmin', 'super_admin'].includes(updCallerRole) ||
            updCallerCode === 'TCSA1';
        const updCallerIsTopAdmin =
            updCallerIsSuperAdmin ||
            ['company_admin', 'companyadmin'].includes(updCallerRole) ||
            updCallerCode === 'TCCA1';

        if (!updCallerIsSuperAdmin) {
            const targetRoleLower = String(req.body.role || '').toLowerCase();
            const targetRoleCodeUpper = String(req.body.roleCode || '').toUpperCase();
            if (['superadmin', 'super_admin'].includes(targetRoleLower) || ['TCSA1', 'SUPER_ADMIN'].includes(targetRoleCodeUpper)) {
                return res.status(403).json({ success: false, message: 'Only a Super Admin can assign Super Admin role or code.' });
            }
        }

        const allowedFields = [
          'name', 'email', 'mobile', 'employeeIdCode', 'department', 'designation', 'shift', 'workingPlace', 'holidayPolicyId', 'gender', 'status', 'employmentStatus', 'payrollEnabled', 'leaveBenefitsEnabled',
          'joiningDate', 'leavingDate', 'roleLevel', 'roleGrade', 'roleCode', 'role', ...(updCallerIsSuperAdmin ? ['company'] : []), 'levelRef', 'gradeRef', 'reportsTo',
          'approver', 'responsibilities', 'responsibilityCodes', 'dataScope', 'address', 'dob', 'bloodGroup',
          'referenceName1', 'referenceNumber1', 'referenceName2', 'referenceNumber2', 'documents'
        ];
        const objectIdFields = ['company', 'levelRef', 'gradeRef', 'reportsTo', 'approver', 'holidayPolicyId'];

        if (req.body.employeeIdCode !== undefined && String(req.body.employeeIdCode || '').trim()) {
            const cleanEmpId = String(req.body.employeeIdCode).trim().toUpperCase();
            const dupEmpId = await User.findOne({
                companyId: req.tenant.companyId,
                _id: { $ne: req.params.id },
                employeeIdCode: cleanEmpId,
            }).select('_id').lean();
            if (dupEmpId) {
                return res.status(400).json({ success: false, message: `Employee ID (${cleanEmpId}) already belongs to another staff member.` });
            }
        }

        let updateData = {};
        allowedFields.forEach(field => {
            if (req.body[field] !== undefined) {
                if (field === 'employeeIdCode') {
                    const cleanEmpId = String(req.body.employeeIdCode || '').trim().toUpperCase();
                    if (cleanEmpId) updateData.employeeIdCode = cleanEmpId;
                } else if (field === 'employmentStatus') {
                    const normalized = normalizeEmploymentStatus(req.body.employmentStatus, null);
                    if (normalized) {
                        updateData.employmentStatus = normalized;
                    }
                } else if (field === 'payrollEnabled') {
                    updateData.payrollEnabled =
                      req.body.payrollEnabled === true || req.body.payrollEnabled === 'true';
                } else if (field === 'leaveBenefitsEnabled') {
                    const val = req.body.leaveBenefitsEnabled;
                    if (val === true || val === 'true') {
                        updateData.leaveBenefitsEnabled = true;
                        updateData.leaveBenefitsUpdatedAt = new Date();
                    } else if (val === false || val === 'false') {
                        updateData.leaveBenefitsEnabled = false;
                        updateData.leaveBenefitsUpdatedAt = new Date();
                    }
                } else if (field === 'documents') {
                    try {
                        updateData.documents = typeof req.body.documents === 'string' ? JSON.parse(req.body.documents) : req.body.documents;
                    } catch (e) {
                        updateData.documents = [];
                    }
                } else if (field === 'dob') {
                    updateData.dob = (req.body.dob && req.body.dob !== 'null') ? new Date(req.body.dob) : null;
                } else if (objectIdFields.includes(field)) {
                    const val = req.body[field];
                    if (val && val !== 'null' && val !== 'undefined' && mongoose.Types.ObjectId.isValid(val)) {
                        updateData[field] = val;
                    } else {
                        updateData[field] = null;
                    }
                } else {
                    updateData[field] = req.body[field];
                }
            }
        });

        // Auto-regenerate roleCode & populate levelRef/roleLevel if levelRef or roleLevel changed
        const newLevelRef = updateData.levelRef || (req.body.levelRef && mongoose.Types.ObjectId.isValid(req.body.levelRef) ? req.body.levelRef : null);
        const newGradeRef = updateData.gradeRef || (req.body.gradeRef && mongoose.Types.ObjectId.isValid(req.body.gradeRef) ? req.body.gradeRef : null);
        const roleLvlNum = req.body.roleLevel ? Number(req.body.roleLevel) : null;

        let levelDoc = null;
        if (roleLvlNum && !isNaN(roleLvlNum)) {
            levelDoc = await Level.findOne({ levelNumber: roleLvlNum, companyId: req.tenant.companyId }).lean();
        }
        if (!levelDoc && newLevelRef && mongoose.Types.ObjectId.isValid(newLevelRef)) {
            levelDoc = await Level.findOne({ _id: newLevelRef, companyId: req.tenant.companyId }).lean();
        }

        if (levelDoc) {
            updateData.levelRef = levelDoc._id;
            updateData.roleLevel = levelDoc.levelNumber;
            if (req.body.roleCode && req.body.roleCode.trim()) {
                updateData.roleCode = req.body.roleCode.trim().toUpperCase();
            } else {
                const settings = await CompanySetting.findOne({ companyId: req.tenant.companyId });
                const orgCode = settings?.orgCode || 'TC';
                const gradeDoc = (newGradeRef && mongoose.Types.ObjectId.isValid(newGradeRef)) ? await Grade.findOne({ _id: newGradeRef, companyId: req.tenant.companyId }).lean() : null;
                const gradeCode = gradeDoc?.code || updateData.roleGrade || 'a';
                let deptPrefix = null;
                const deptName = updateData.department || (await User.findOne({ _id: req.params.id, companyId: req.tenant.companyId }))?.department;
                if (deptName) {
                    const dept = await Department.findOne({ name: deptName, companyId: req.tenant.companyId });
                    deptPrefix = dept?.prefix || null;
                }
                updateData.roleCode = await generateRoleCode(orgCode, levelDoc, gradeCode, deptPrefix, req.tenant.companyId);
            }
        } else if (req.body.roleCode && req.body.roleCode.trim()) {
            updateData.roleCode = req.body.roleCode.trim().toUpperCase();
        }

        // Handle profile image upload
        if (req.file) {
            const base64Image = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
            const uploadResult = await uploadProfileImage(base64Image, req.params.id);
            if (uploadResult) {
                updateData.profileImage = uploadResult.url;
            }
        }

        let employee = await User.findOne({ _id: req.params.id, companyId: req.tenant.companyId });
        if (!employee) return res.status(404).json({ success: false, message: 'Employee not found' });

        if (updateData.reportsTo && mongoose.Types.ObjectId.isValid(updateData.reportsTo)) {
            const managerDoc = await User.findOne({ _id: updateData.reportsTo, companyId: req.tenant.companyId }).populate('levelRef').lean();
            if (managerDoc) {
                const mgrLvl = Number(managerDoc.levelRef?.levelNumber || managerDoc.roleLevel);
                const targetLvl = Number(updateData.roleLevel || employee.roleLevel || levelDoc?.levelNumber);
                if (mgrLvl && targetLvl && mgrLvl >= targetLvl) {
                    if (mgrLvl === targetLvl) {
                        return res.status(400).json({
                            success: false,
                            message: `Cannot assign ${managerDoc.name} (Level ${mgrLvl}) as Reporting Manager. Reporting Manager cannot be at the SAME level.`
                        });
                    } else {
                        return res.status(400).json({
                            success: false,
                            message: `Cannot assign ${managerDoc.name} (Level ${mgrLvl}) as Reporting Manager. Reporting Manager must be from a higher level than Level ${targetLvl}.`
                        });
                    }
                }
            }
        }

        const oldWorkingPlace = employee.workingPlace ? employee.workingPlace.toString() : null;
        const oldShift = employee.shift ? employee.shift.toString() : null;

        if (password && String(password).trim()) {
            const trimmedPass = String(password).trim();
            employee.password = trimmedPass;
        }

        const passwordWasChanged = employee.isModified('password');
        const statusLower = String(updateData.status || employee.status || '').toLowerCase();
        const isDeactivated = ['inactive', 'terminated', 'suspended', 'locked'].includes(statusLower);

        // Material Movement Exit Clearance check before deactivating/terminating an employee
        const wasAlreadyInactive = ['inactive', 'terminated', 'suspended', 'locked'].includes(String(employee.status || '').toLowerCase());
        const isSuperOverride = updCallerIsTopAdmin && (req.body.forceExit === true || req.body.forceExit === 'true');
        if (isDeactivated && !wasAlreadyInactive && !isSuperOverride) {
            const clearance = await computeEmployeeMaterialClearance(employee._id, req.tenant.companyId);
            if (!clearance.cleared) {
                return res.status(409).json({
                    success: false,
                    message: 'Cannot deactivate employee: outstanding Material Movement custody or pending operations must be cleared first (or pass forceExit=true for Super Admin override).',
                    clearance,
                });
            }
        }

        // If joiningDate was changed without an explicit manual toggle in this request,
        // clear manual override so leave benefits auto-adjust to the new joiningDate (ON >= 3m, OFF < 3m).
        const toDateKey = (d) => {
            if (!d) return '';
            const dt = new Date(d);
            return isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
        };
        if (
            updateData.joiningDate !== undefined &&
            toDateKey(updateData.joiningDate) !== toDateKey(employee.joiningDate) &&
            updateData.leaveBenefitsEnabled === undefined
        ) {
            updateData.leaveBenefitsEnabled = null;
            updateData.leaveBenefitsUpdatedAt = null;
        }

        Object.assign(employee, updateData);
        await employee.save();

        // Keep HR Employee record in sync for employmentStatus, payrollEnabled, status & leavingDate
        const hrSyncFields = {};
        if (updateData.employmentStatus) hrSyncFields.employmentStatus = updateData.employmentStatus;
        if (updateData.payrollEnabled !== undefined) hrSyncFields.payrollEnabled = updateData.payrollEnabled;
        if (updateData.leaveBenefitsEnabled !== undefined) {
            hrSyncFields.leaveBenefitsEnabled = updateData.leaveBenefitsEnabled;
            hrSyncFields.leaveBenefitsUpdatedAt = updateData.leaveBenefitsUpdatedAt;
        }
        if (updateData.status) {
            const st = String(updateData.status).toUpperCase();
            if (['ACTIVE', 'INACTIVE', 'TERMINATED'].includes(st)) hrSyncFields.status = st;
        }
        if (updateData.leavingDate !== undefined) {
            hrSyncFields.leavingDate = updateData.leavingDate ? new Date(updateData.leavingDate) : null;
        }
        if (Object.keys(hrSyncFields).length > 0) {
            await Employee.updateOne(
                { companyId: req.tenant.companyId, userId: employee._id },
                { $set: hrSyncFields }
            ).catch(() => {});
        }

        // Real-time Force Logout of active mobile/web sessions on password reset or deactivation
        try {
            const io = req.app.get('io');
            if (io && (passwordWasChanged || isDeactivated)) {
                const empIdStr = employee._id.toString();
                io.to(empIdStr).emit('forceLogout', empIdStr);
                if (employee.employeeIdCode) {
                    io.to(employee.employeeIdCode).emit('forceLogout', employee.employeeIdCode);
                }
                const effectiveCompanyId = employee.companyId?._id || employee.companyId || employee.company;
                if (effectiveCompanyId) {
                    io.to(`company:${effectiveCompanyId}`).emit('forceLogout', empIdStr);
                }
            }
        } catch (_) {}

        // Trigger notifications if workingPlace or shift was updated
        try {
            const autoNotif = require('../services/autoNotificationService');
            const io = req.app.get('io');

            // 1. Workplace Relocation
            if (updateData.workingPlace && updateData.workingPlace.toString() !== oldWorkingPlace) {
                const Location = require('../models/Location');
                const locDoc = await Location.findById(updateData.workingPlace);
                const locName = locDoc ? (locDoc.name || locDoc.address || 'New Office') : 'New Office';
                await autoNotif.triggerWorkplaceRelocated(employee._id, locName, io);
            }

            // 2. Shift Update
            if (updateData.shift && updateData.shift.toString() !== oldShift) {
                const Shift = require('../models/Shift');
                const shiftDoc = await Shift.findById(updateData.shift);
                const timingStr = shiftDoc ? `${shiftDoc.name} (${shiftDoc.startTime} - ${shiftDoc.endTime})` : 'your shift';
                await autoNotif.triggerShiftStartingReminder(employee._id, timingStr, io);
            }
        } catch (notifErr) {
            console.error('Employee update notification error:', notifErr.message);
        }

        // Invalidate tracking cache for this user (shift, role, level, geofence changes)
        trackingCache.invalidateUser(req.params.id);
        if (employee.companyId || employee.company) {
            trackingCache.invalidateGeofences(employee.companyId || employee.company);
        }

        res.status(200).json({
            success: true,
            data: employee,
        });
    } catch (err) {
        console.error('updateEmployee error:', err);
        res.status(400).json({ success: false, message: err.message });
    }
};

// @desc    Upload employee document directly to Cloudinary
// @route   POST /api/employees/upload-document
// @access  Private/Admin
exports.uploadEmployeeDocument = async (req, res) => {
    try {
        const { file, docType, docName } = req.body;
        if (!file) {
            return res.status(400).json({ success: false, message: 'Please provide file data' });
        }

        const uploadRes = await uploadToCloudinary(file, 'hrms/employee_documents');
        if (!uploadRes || !uploadRes.url) {
            return res.status(500).json({ success: false, message: 'Cloudinary upload failed' });
        }

        res.status(200).json({
            success: true,
            url: uploadRes.url,
            publicId: uploadRes.publicId,
            docType: docType || 'Other',
            docName: docName || 'Document'
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// @desc    Delete employee permanently from database
// @route   DELETE /api/employees/:id
// @access  Private/Admin
exports.deleteEmployee = async (req, res, next) => {
    try {
        const employeeId = req.params.id;
        const tenantCompanyId = req.tenant?.companyId || req.user?.companyId || req.user?.company;

        let user = await User.findById(employeeId);
        if (!user) {
            const empDoc = await Employee.findById(employeeId);
            if (empDoc && empDoc.userId) {
                user = await User.findById(empDoc.userId);
            }
        }

        if (!user) {
            await Employee.deleteMany({
                $or: [{ userId: employeeId }, { _id: employeeId }]
            });
            return res.status(200).json({ success: true, message: 'Employee record removed', data: {} });
        }

        // Scope check for Company Admin
        if (req.user && req.user.scope !== 'GLOBAL' && req.user.role !== 'superadmin' && req.user.role !== 'TCSA1') {
            const userCompId = user.companyId || user.company;
            const reqCompId = req.user.companyId || req.user.company;
            if (userCompId && reqCompId && userCompId.toString() !== reqCompId.toString()) {
                return res.status(403).json({ success: false, message: 'Forbidden: Employee belongs to another company' });
            }
        }

        const empCode = user.employeeIdCode || user.employeeId;
        const effectiveCompanyId = user.companyId || user.company || req.tenant.companyId;

        // Guard: prevent permanent deletion while employee holds active barcodes or pending material operations
        const forceDelete = req.query.forceDelete === 'true' || req.body?.forceDelete === true;
        if (!forceDelete) {
            const clearance = await computeEmployeeMaterialClearance(user._id, effectiveCompanyId);
            if (!clearance.cleared) {
                return res.status(409).json({
                    success: false,
                    message: 'Cannot delete employee: active Material Movement barcodes or pending operations exist. Clear custody first or pass forceDelete=true.',
                    clearance,
                });
            }
        }

        // 1. Unlink any subordinate employees who report to this employee
        await User.updateMany(
            { companyId: effectiveCompanyId, reportsTo: user._id },
            { $unset: { reportsTo: "" } }
        );

        // 2. Cascade delete all records across all collections permanently
        await Promise.all([
            User.findByIdAndDelete(employeeId),
            Employee.deleteMany({ companyId: effectiveCompanyId, $or: [{ userId: user._id }, { employeeId: empCode }] }),
            Attendance.deleteMany({ companyId: effectiveCompanyId, user: user._id }),
            Leave.deleteMany({ companyId: effectiveCompanyId, user: user._id }),
            LeaveBalance.deleteMany({ companyId: effectiveCompanyId, user: user._id }),
            LeaveLedger.deleteMany({ companyId: effectiveCompanyId, user: user._id }),
            RawTrackingPoint.deleteMany({ companyId: effectiveCompanyId, userId: user._id }),
            LiveEmployeeStatus.deleteMany({ companyId: effectiveCompanyId, userId: user._id }),
            TrackingSession.deleteMany({ companyId: effectiveCompanyId, userId: user._id }),
            CustomerVisit.deleteMany({ companyId: effectiveCompanyId, userId: user._id }),
            Notification.deleteMany({ user: user._id }),
            EmployeeNotification.deleteMany({ employeeId: user._id })
        ]);

        // 3. Force logout active sessions via Socket.io
        const io = req.app.get('io');
        if (io) {
            io.to(`company:${effectiveCompanyId}`).emit('forceLogout', employeeId);
            io.to(`company:${effectiveCompanyId}`).emit('employeeDeleted', employeeId);
            if (user._id) {
                io.to(user._id.toString()).emit('forceLogout', user._id.toString());
            }
        }

        res.status(200).json({
            success: true,
            message: 'Employee permanently deleted from database and removed from all views.',
            data: {},
        });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
};

/**
 * Compute complete Material Movement exit clearance status for an employee.
 */
async function computeEmployeeMaterialClearance(userId, companyId) {
    const Barcode = require('../modules/material/models/Barcode');
    const Transaction = require('../modules/material/models/Transaction');
    const Transfer = require('../modules/material/models/Transfer');
    const Return = require('../modules/material/models/Return');
    const StoreConfiguration = require('../models/StoreConfiguration');

    const compFilter = companyId ? { companyId } : {};
    const IN_FLIGHT_BARCODE_STATUSES = [
        'Active', 'issued', 'pending_acceptance',
        'Transfer Pending', 'Return Pending', 'Exchange Pending',
        'Split Pending', 'Close Pending', 'Merge Pending',
    ];
    const OPEN_TXN_STATUSES = [
        'submitted', 'tl_approved', 'mgt_approved', 'ready_for_dispatch',
        'ready_for_dispatch_checklist', 'ready_for_return_checklist',
        'store_accepted', 'handler_assigned', 'dispatched', 'received',
        'active', 'partially_returned',
    ];

    const [activeBarcodes, pendingTransfers, pendingReturns, openHandlerTxns, storeCfg] = await Promise.all([
        Barcode.find({ ...compFilter, owner: userId, status: { $in: IN_FLIGHT_BARCODE_STATUSES } })
            .select('barcode materialName status transactionId')
            .lean(),
        Transfer.find({ ...compFilter, $or: [{ fromUser: userId }, { toUser: userId }], status: { $in: ['pending', 'approved'] } })
            .select('barcode status fromUser toUser transactionId')
            .lean(),
        Return.find({ ...compFilter, $or: [{ fromUser: userId }, { returnHandler: userId }], status: { $in: ['pending', 'handler_assigned', 'collected', 'store_received', 'ready_for_return_checklist', 'escalated'] } })
            .select('barcode status transactionId')
            .lean(),
        Transaction.find({ ...compFilter, handler: userId, status: { $in: OPEN_TXN_STATUSES } })
            .select('transactionId status')
            .lean(),
        StoreConfiguration.findOne({ ...compFilter, teamLead: userId }).select('_id').lean(),
    ]);

    const cleared =
        activeBarcodes.length === 0 &&
        pendingTransfers.length === 0 &&
        pendingReturns.length === 0 &&
        openHandlerTxns.length === 0 &&
        !storeCfg;

    return {
        cleared,
        activeBarcodesCount: activeBarcodes.length,
        activeBarcodes,
        pendingTransfersCount: pendingTransfers.length,
        pendingTransfers,
        pendingReturnsCount: pendingReturns.length,
        pendingReturns,
        openHandlerTransactionsCount: openHandlerTxns.length,
        openHandlerTransactions: openHandlerTxns,
        isConfiguredStoreTeamLead: Boolean(storeCfg),
    };
}

// @desc    Get Material Movement exit clearance status for an employee
// @route   GET /api/employees/:id/material-clearance
// @access  Private/Admin
exports.getEmployeeMaterialClearance = async (req, res) => {
    try {
        const companyId = req.tenant?.companyId || req.user?.companyId || null;
        const clearance = await computeEmployeeMaterialClearance(req.params.id, companyId);
        return res.status(200).json({ success: true, data: clearance });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
};

const EXCEL_PLACEHOLDERS = new Set(['na', 'n/a', 'none', 'null', '-', '—', '--', 'undefined']);

function cleanExcelCell(val) {
    if (val === undefined || val === null) return null;
    if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (!s || EXCEL_PLACEHOLDERS.has(s.toLowerCase())) return null;
    return s;
}

function isEmptyDbValue(val) {
    if (val === undefined || val === null) return true;
    if (val instanceof Date) return Number.isNaN(val.getTime());
    const s = String(val).trim();
    return !s || EXCEL_PLACEHOLDERS.has(s.toLowerCase());
}

const EXCEL_MONTH_MAP = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11,
};

/** Parse Excel serial numbers, ISO strings, DD MMM YYYY, or DD/MM/YYYY into a valid UTC Date (or null). */
function parseExcelDate(val) {
    if (val === undefined || val === null || val === '') return null;
    if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
    if (typeof val === 'number' && Number.isFinite(val) && val > 10000 && val < 90000) {
        // Excel serial date (epoch 1899-12-30 UTC)
        const utcMs = Math.round((val - 25569) * 86400 * 1000);
        const d = new Date(utcMs);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    const raw = cleanExcelCell(val);
    if (!raw) return null;
    // YYYY-MM-DD
    const ymd = /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/.exec(raw);
    if (ymd) {
        const year = Number(ymd[1]);
        const month = Number(ymd[2]);
        const day = Number(ymd[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            const d = new Date(Date.UTC(year, month - 1, day));
            if (!Number.isNaN(d.getTime())) return d;
        }
    }
    // DD/MM/YYYY or DD-MM-YYYY
    const dmy = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(raw);
    if (dmy) {
        const day = Number(dmy[1]);
        const month = Number(dmy[2]);
        const year = Number(dmy[3]);
        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            const d = new Date(Date.UTC(year, month - 1, day));
            if (!Number.isNaN(d.getTime())) return d;
        }
    }
    // DD MMM YYYY or DD-MMM-YYYY (e.g. "15 May 1995" from styled Excel export)
    const dMonY = /^(\d{1,2})[\s\-]+([A-Za-z]+)[\s\-,]+(\d{4})$/.exec(raw);
    if (dMonY) {
        const day = Number(dMonY[1]);
        const monIdx = EXCEL_MONTH_MAP[dMonY[2].toLowerCase()];
        const year = Number(dMonY[3]);
        if (monIdx !== undefined && day >= 1 && day <= 31) {
            const d = new Date(Date.UTC(year, monIdx, day));
            if (!Number.isNaN(d.getTime())) return d;
        }
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Parse either separate Name/Number columns or combined "Name (Number)" column. */
function parseReferenceFields(combinedRaw, nameRaw, numberRaw) {
    let refName = cleanExcelCell(nameRaw);
    let refNumber = cleanExcelCell(numberRaw);
    const combined = cleanExcelCell(combinedRaw);
    if (combined && (!refName || !refNumber)) {
        const match = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(combined);
        if (match) {
            if (!refName) refName = cleanExcelCell(match[1]);
            if (!refNumber) refNumber = cleanExcelCell(match[2]);
        } else if (/^\+?[0-9\s-]{7,15}$/.test(combined)) {
            if (!refNumber) refNumber = combined;
        } else if (!refName) {
            refName = combined;
        }
    }
    return { name: refName, number: refNumber };
}

/** Extract rows from either a plain Row-1 Excel sheet or a styled banner/KPI Excel sheet (e.g. Row-6 header). */
function extractExcelRows(xlsx, sheet) {
    const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    if (!Array.isArray(matrix) || matrix.length === 0) return [];
    const headerHints = ['full name', 'name', 'email', 'contact number', 'mobile', 'emp id', 'department', 'designation'];
    let headerIdx = 0;
    const scanLimit = Math.min(matrix.length, 15);
    for (let i = 0; i < scanLimit; i += 1) {
        const rowCells = (matrix[i] || []).map((c) => String(c || '').trim().toLowerCase());
        const matches = rowCells.filter((cell) => headerHints.some((h) => cell === h || cell.includes(h))).length;
        if (matches >= 2) {
            headerIdx = i;
            break;
        }
    }
    const headers = (matrix[headerIdx] || []).map((h) => String(h || '').trim());
    const out = [];
    for (let r = headerIdx + 1; r < matrix.length; r += 1) {
        const line = matrix[r] || [];
        const hasAnyValue = line.some((v) => v !== '' && v !== null && v !== undefined);
        if (!hasAnyValue) continue;
        const obj = {};
        headers.forEach((h, cIdx) => {
            if (h) obj[h] = line[cIdx];
        });
        out.push(obj);
    }
    return out;
}

// @desc    Bulk upload employees via Excel (creates new employees + safely fills missing profile fields on existing employees without overriding existing fields)
// @route   POST /api/employees/bulk-upload
// @access  Private/Admin
exports.bulkUpload = async (req, res, next) => {
    try {
        // Validation: At least one Department, Designation, Shift, Working Place, Leave Type must exist
        const companyId = req.tenant.companyId;
        const [deptCount, desigCount, shiftCount, locCount, leaveTypeCount] = await Promise.all([
            Department.countDocuments({ companyId }),
            Designation.countDocuments({ companyId }),
            Shift.countDocuments({ companyId }),
            Location.countDocuments({ companyId }),
            LeaveType.countDocuments({ companyId })
        ]);

        if (deptCount === 0 || desigCount === 0 || shiftCount === 0 || locCount === 0 || leaveTypeCount === 0) {
            return res.status(400).json({
                success: false,
                message: 'Please complete office setup (Departments, Designations, Shifts, Working Places, and Leave Types) before adding employees.'
            });
        }

        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Please upload an excel file' });
        }

        const xlsx = require('xlsx'); // lazy: keep out of RAM until an import runs
        const workbook = xlsx.read(req.file.buffer, { type: 'buffer', cellDates: false });
        const sheetName = workbook.SheetNames[0];
        const rawData = extractExcelRows(xlsx, workbook.Sheets[sheetName]);

        const [shifts, locations, existingUsers] = await Promise.all([
            Shift.find({ companyId }),
            Location.find({ companyId }),
            User.find(
                { $or: [{ companyId }, { company: companyId }] },
                'email mobile employeeIdCode roleCode address dob bloodGroup referenceName1 referenceNumber1 referenceName2 referenceNumber2 joiningDate employmentStatus'
            ).lean(),
        ]);

        const existingByEmail = new Map();
        const existingByMobile = new Map();
        const usedEmpCodes = new Set();
        existingUsers.forEach((u) => {
            if (u.email) existingByEmail.set(String(u.email).toLowerCase().trim(), u);
            if (u.mobile) existingByMobile.set(String(u.mobile).trim(), u);
            if (u.employeeIdCode) usedEmpCodes.add(String(u.employeeIdCode).toUpperCase().trim());
        });

        const seenEmails = new Set();
        const seenMobiles = new Set();
        const createdEmployees = [];
        let updatedExistingCount = 0;

        for (const row of rawData) {
            const findRaw = (exactKeys, partialKeys = []) => {
                const rowKeys = Object.keys(row);
                // Prefer exact header match first so "Role Code" never collides with "Role", "Reference 1 Name" never collides with "Name", etc.
                let foundKey = rowKeys.find((k) => exactKeys.includes(k.toLowerCase().trim()));
                if (!foundKey && partialKeys.length > 0) {
                    foundKey = rowKeys.find((k) => {
                        const cleanK = k.toLowerCase().trim();
                        return partialKeys.some((key) => cleanK === key || cleanK.includes(key));
                    });
                }
                return foundKey !== undefined ? row[foundKey] : undefined;
            };
            const findClean = (exactKeys, partialKeys = []) => cleanExcelCell(findRaw(exactKeys, partialKeys));

            const firstName = findClean(['first name', 'firstname']);
            const lastName = findClean(['last name', 'lastname']);
            let name = '';
            if (firstName && lastName) name = `${firstName} ${lastName}`;
            else if (firstName) name = firstName;
            else if (lastName) name = lastName;
            if (!name) {
                name = findClean(['full name', 'name', 'employee name', 'staff name']) || '';
            }

            const rawMobile = findClean(['contact number', 'mobile', 'mobile number', 'phone number', 'contact no', 'contact']);
            let mobile = rawMobile ? String(rawMobile).trim() : '';
            const rawEmail = findClean(['email', 'email address', 'mail']);
            let email = rawEmail ? String(rawEmail).toLowerCase().trim() : '';

            // Special case: "Contact" might contain email in some formats
            if (!email && rawMobile && String(rawMobile).includes('@')) {
                email = String(rawMobile).toLowerCase().trim();
                mobile = '';
            }

            // Parse all newly supported profile fields (NEVER reads/touches documents)
            const rawEmpId = findClean(['emp id', 'employee id', 'employee code', 'employeeidcode', 'emp code']);
            const empIdCode = rawEmpId ? String(rawEmpId).trim().toUpperCase() : null;
            const rawRoleCode = findClean(['role code', 'rolecode']);
            const roleCode = rawRoleCode ? String(rawRoleCode).trim().toUpperCase() : null;
            const address = findClean(['address', 'residential address', 'home address']);
            const dob = parseExcelDate(findRaw(['date of birth', 'dob', 'birth date']));
            const bloodGroup = findClean(['blood group', 'bloodgroup', 'blood']);
            const joiningDate = parseExcelDate(findRaw(['joining date', 'date of joining', 'doj', 'join date']));
            const rawEmpStatus = findClean(['employment status']);
            const employmentStatus = rawEmpStatus ? normalizeEmploymentStatus(rawEmpStatus, null) : null;

            const ref1 = parseReferenceFields(
                findRaw(['reference 1', 'ref 1']),
                findRaw(['reference 1 name', 'ref 1 name', 'reference name 1']),
                findRaw(['reference 1 number', 'reference 1 mobile', 'ref 1 number', 'reference number 1'])
            );
            const ref2 = parseReferenceFields(
                findRaw(['reference 2', 'ref 2']),
                findRaw(['reference 2 name', 'ref 2 name', 'reference name 2']),
                findRaw(['reference 2 number', 'reference 2 mobile', 'ref 2 number', 'reference number 2'])
            );

            // Check if this row belongs to an EXISTING employee in the same company
            const existing = (email && existingByEmail.get(email)) || (mobile && existingByMobile.get(mobile)) || null;
            if (existing) {
                // Non-destructive fill-only: populate ONLY missing/empty profile fields, NEVER override existing data, passwords, or documents!
                const patch = {};
                if (empIdCode && isEmptyDbValue(existing.employeeIdCode) && !usedEmpCodes.has(empIdCode)) {
                    patch.employeeIdCode = empIdCode;
                    usedEmpCodes.add(empIdCode);
                }
                if (roleCode && isEmptyDbValue(existing.roleCode)) patch.roleCode = roleCode;
                if (address && isEmptyDbValue(existing.address)) patch.address = address;
                if (dob && isEmptyDbValue(existing.dob)) patch.dob = dob;
                if (bloodGroup && isEmptyDbValue(existing.bloodGroup)) patch.bloodGroup = bloodGroup;
                if (ref1.name && isEmptyDbValue(existing.referenceName1)) patch.referenceName1 = ref1.name;
                if (ref1.number && isEmptyDbValue(existing.referenceNumber1)) patch.referenceNumber1 = ref1.number;
                if (ref2.name && isEmptyDbValue(existing.referenceName2)) patch.referenceName2 = ref2.name;
                if (ref2.number && isEmptyDbValue(existing.referenceNumber2)) patch.referenceNumber2 = ref2.number;
                if (joiningDate && isEmptyDbValue(existing.joiningDate)) patch.joiningDate = joiningDate;
                if (employmentStatus && isEmptyDbValue(existing.employmentStatus)) patch.employmentStatus = employmentStatus;

                if (Object.keys(patch).length > 0) {
                    await User.updateOne({ _id: existing._id }, { $set: patch });
                    Object.assign(existing, patch);
                    updatedExistingCount += 1;
                }
                continue;
            }

            // Brand-new employee flow
            if (!email && mobile) {
                email = `${name.replace(/\s/g, '').toLowerCase()}@gmail.com`;
            }
            if (!name || !email || !mobile) continue;
            if (seenEmails.has(email) || seenMobiles.has(mobile)) continue;

            seenEmails.add(email);
            seenMobiles.add(mobile);

            let gender = findClean(['gender', 'sex']) || 'Male';
            gender = gender.charAt(0).toUpperCase() + gender.slice(1).toLowerCase();
            if (!['Male', 'Female'].includes(gender)) gender = 'Male';

            const shiftName = findClean(['shift', 'work shift']);
            const matchedShift = shiftName
                ? shifts.find((s) => s.name.toLowerCase() === shiftName.toLowerCase())
                : null;

            const locName = findClean(['present working place', 'working place', 'location', 'office']);
            const matchedLoc = locName
                ? locations.find((l) => l.name.toLowerCase() === locName.toLowerCase())
                : null;

            let status = (findClean(['status', 'active status']) || 'active').toLowerCase();
            if (!['active', 'inactive'].includes(status)) status = 'active';

            const deptDesig = findClean(['designation /department', 'designation/department']);
            let department = findClean(['department', 'dept']);
            let designation = findClean(['designation', 'post']);

            if (deptDesig) {
                const parts = deptDesig.split('/');
                if (parts.length >= 2) {
                    if (!designation) designation = parts[0].trim();
                    if (!department) department = parts[1].trim();
                } else if (parts.length === 1 && !designation) {
                    designation = parts[0].trim();
                }
            }

            const passwordVal = findClean(['password']);
            const finalPassword = passwordVal || 'password123';

            const newUserDoc = {
                companyId,
                company: companyId,
                name,
                email,
                mobile,
                gender,
                department: department || 'Internal',
                designation: designation || 'Staff',
                shift: matchedShift ? matchedShift._id : (shifts[0]?._id),
                workingPlace: matchedLoc ? matchedLoc._id : (locations[0]?._id),
                status,
                employmentStatus: employmentStatus || 'Training',
                password: finalPassword,
                role: 'employee',
            };

            if (empIdCode && !usedEmpCodes.has(empIdCode)) {
                newUserDoc.employeeIdCode = empIdCode;
                usedEmpCodes.add(empIdCode);
            }
            if (roleCode) newUserDoc.roleCode = roleCode;
            if (address) newUserDoc.address = address;
            if (dob) newUserDoc.dob = dob;
            if (bloodGroup) newUserDoc.bloodGroup = bloodGroup;
            if (ref1.name) newUserDoc.referenceName1 = ref1.name;
            if (ref1.number) newUserDoc.referenceNumber1 = ref1.number;
            if (ref2.name) newUserDoc.referenceName2 = ref2.name;
            if (ref2.number) newUserDoc.referenceNumber2 = ref2.number;
            if (joiningDate) newUserDoc.joiningDate = joiningDate;

            try {
                const created = await User.create(newUserDoc);
                createdEmployees.push(created);
                existingByEmail.set(email, created);
                existingByMobile.set(mobile, created);
            } catch (createErr) {
                console.warn('[BulkUpload] Skipped row:', email, createErr.message);
            }
        }

        if (createdEmployees.length === 0 && updatedExistingCount === 0) {
            return res.status(200).json({
                success: true,
                message: 'Staff list processed. No new records or missing fields were found to update.',
                count: 0,
                updatedCount: 0,
                data: []
            });
        }

        const summaryParts = [];
        if (createdEmployees.length > 0) summaryParts.push(`${createdEmployees.length} new staff member(s) added`);
        if (updatedExistingCount > 0) summaryParts.push(`${updatedExistingCount} existing staff updated with missing fields`);

        res.status(201).json({
            success: true,
            message: `Upload complete. ${summaryParts.join(', ')}.`,
            count: createdEmployees.length,
            updatedCount: updatedExistingCount,
            data: createdEmployees,
        });
    } catch (err) {
        res.status(200).json({ success: true, message: 'Processed with some skips: ' + err.message });
    }
};

// @desc    Export all employees to styled Excel (.xlsx) matching Petty Cash Excel UI (no documents column)
// @route   GET /api/employees/export
// @access  Private/Admin
exports.exportEmployees = async (req, res, next) => {
    try {
        const { buildStyledTableWorkbook, formatReadableDate } = require('../utils/styledExcelBuilder');
        const companyId = req.tenant?.companyId;
        const empFilter = { role: 'employee' };
        if (companyId) {
            empFilter.$or = [{ companyId }, { company: companyId }];
        }
        const employees = await User.find(empFilter).populate('shift').populate('workingPlace');

        const deptSet = new Set();
        const shiftSet = new Set();
        const rows = employees.map((emp, idx) => {
            const dept = emp.department || '';
            const shiftName = emp.shift?.name || 'General Shift';
            if (dept) deptSet.add(dept);
            if (shiftName) shiftSet.add(shiftName);
            return {
                srNo: idx + 1,
                empId: emp.employeeIdCode || '',
                name: emp.name || '',
                email: emp.email || '',
                mobile: emp.mobile || '',
                gender: emp.gender || 'Male',
                roleCode: emp.roleCode || '',
                employmentStatus: emp.employmentStatus || 'Training',
                shift: shiftName,
                department: dept,
                designation: emp.designation || '',
                workingPlace: emp.workingPlace?.name || '',
                address: emp.address || '',
                dob: emp.dob ? formatReadableDate(emp.dob) : '',
                bloodGroup: emp.bloodGroup || '',
                ref1Name: emp.referenceName1 || '',
                ref1Number: emp.referenceNumber1 || '',
                ref2Name: emp.referenceName2 || '',
                ref2Number: emp.referenceNumber2 || '',
                joiningDate: formatReadableDate(emp.joiningDate || emp.createdAt),
            };
        });

        const columns = [
            { header: 'Sr No', key: 'srNo', width: 8, align: 'center' },
            { header: 'Emp ID', key: 'empId', width: 16, align: 'center', bold: true },
            { header: 'Full Name', key: 'name', width: 26, bold: true },
            { header: 'Email', key: 'email', width: 30 },
            { header: 'Contact Number', key: 'mobile', width: 18, align: 'center' },
            { header: 'Gender', key: 'gender', width: 12, align: 'center' },
            { header: 'Role Code', key: 'roleCode', width: 15, align: 'center' },
            { header: 'Employment Status', key: 'employmentStatus', width: 18, align: 'center' },
            { header: 'Shift', key: 'shift', width: 20, align: 'center' },
            { header: 'Department', key: 'department', width: 20 },
            { header: 'Designation', key: 'designation', width: 22 },
            { header: 'Present Working Place', key: 'workingPlace', width: 24 },
            { header: 'Address', key: 'address', width: 36, wrapText: true },
            { header: 'Date of Birth', key: 'dob', width: 18, align: 'center' },
            { header: 'Blood Group', key: 'bloodGroup', width: 14, align: 'center' },
            { header: 'Reference 1 Name', key: 'ref1Name', width: 22 },
            { header: 'Reference 1 Number', key: 'ref1Number', width: 18, align: 'center' },
            { header: 'Reference 2 Name', key: 'ref2Name', width: 22 },
            { header: 'Reference 2 Number', key: 'ref2Number', width: 18, align: 'center' },
            { header: 'Joining Date', key: 'joiningDate', width: 18, align: 'center', bold: true },
        ];

        const wb = await buildStyledTableWorkbook({
            sheetName: 'Employees',
            title: 'Employee Directory & Details Report',
            subtitle: `Total Employees: ${rows.length}`,
            kpis: [
                { label: 'Total Employees', value: rows.length, color: 'FF0F172A' },
                { label: 'Departments', value: deptSet.size, color: 'FF4338CA' },
                { label: 'Active Shifts', value: shiftSet.size, color: 'FF047857' },
            ],
            columns,
            rows,
        });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="Employees_Data.xlsx"');
        await wb.xlsx.write(res);
        res.end();
    } catch (err) {
        if (res.headersSent) return res.end();
        res.status(400).json({ success: false, message: err.message });
    }
};

// @desc    Get single employee profile (tenant-scoped, safe fields)
// @route   GET /api/employees/me  |  GET /api/employees/:id
// @access  Private
exports.getEmployeeById = async (req, res) => {
    try {
        const companyId = req.tenant?.companyId;
        const targetId = req.params.id === 'me' || !req.params.id
            ? String(req.user?._id || req.user?.id || '')
            : String(req.params.id);
        if (!mongoose.Types.ObjectId.isValid(targetId)) {
            return res.status(400).json({ success: false, message: 'Invalid employee ID' });
        }
        const filter = { _id: targetId };
        if (companyId) {
            filter.$or = [{ companyId }, { company: companyId }];
        }
        const emp = await User.findOne(filter)
            .select('name fullName email mobile employeeId employeeIdCode role roleCode designation department status levelRef roleLevel reportsTo approver workingPlace profileImage')
            .populate('levelRef', 'name code category levelNumber')
            .populate('reportsTo', 'name fullName employeeIdCode email designation role')
            .populate('workingPlace', 'name address latitude longitude radius')
            .lean();
        if (!emp) {
            return res.status(404).json({ success: false, message: 'Employee not found' });
        }
        return res.status(200).json({ success: true, data: emp });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
};
