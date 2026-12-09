const mongoose = require('mongoose');
const Holiday = require('../models/Holiday');
const HolidayPolicy = require('../models/HolidayPolicy');
const User = require('../models/User');
const {
  toIdStr,
  resolveDefaultPolicyId,
  buildHolidayQueryForPolicy,
  getHolidayQueryForUser,
} = require('../services/holidayPolicyService');

let legacyIndexDropped = false;
const ensureMultiPolicyIndex = async () => {
  if (legacyIndexDropped) return;
  try {
    await Holiday.collection.dropIndex('companyId_1_holiday_date_1_holiday_name_1');
  } catch (_) {
    // Ignore if index doesn't exist
  }
  legacyIndexDropped = true;
};

const ensureDefaultPolicy = async (companyId) => {
  if (!companyId) return null;
  let def = await HolidayPolicy.findOne({ companyId, isDefault: true });
  if (!def) {
    try {
      def = await HolidayPolicy.create({
        companyId,
        name: 'Office Default',
        description: 'Default company holiday calendar for all unassigned employees',
        isDefault: true,
        status: 'active',
      });
    } catch (_) {
      def = await HolidayPolicy.findOne({ companyId, isDefault: true })
        || await HolidayPolicy.findOne({ companyId, name: 'Office Default' });
    }
  }
  return def;
};

// @desc    Get all holiday policies for company (with holiday & employee counts)
// @route   GET /api/holidays/policies
// @access  Private
exports.getHolidayPolicies = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const defPolicy = await ensureDefaultPolicy(companyId);
    const defaultIdStr = defPolicy ? String(defPolicy._id) : null;

    const [policies, allHolidays, allEmployees] = await Promise.all([
      HolidayPolicy.find({ companyId, status: 'active' }).sort({ isDefault: -1, name: 1 }).lean(),
      Holiday.find({ companyId }).select('_id holidayPolicyId status').lean(),
      User.find({
        companyId,
        status: { $in: ['ACTIVE', 'active'] },
        role: { $nin: ['superadmin', 'company_admin', 'admin'] },
      }).select('_id name employeeIdCode department designation holidayPolicyId').sort('name').lean(),
    ]);

    const enriched = policies.map((p) => {
      const pid = String(p._id);
      const isDef = Boolean(p.isDefault) || (defaultIdStr && pid === defaultIdStr);
      const holidayCount = allHolidays.filter((h) => {
        const hp = toIdStr(h.holidayPolicyId);
        return isDef ? (!hp || hp === pid) : hp === pid;
      }).length;
      const assignedEmployees = allEmployees.filter((u) => {
        const up = toIdStr(u.holidayPolicyId);
        return isDef ? (!up || up === pid) : up === pid;
      });
      return {
        ...p,
        holidayCount,
        employeeCount: assignedEmployees.length,
        employeeIds: assignedEmployees.map((u) => String(u._id)),
      };
    });

    res.status(200).json({
      success: true,
      data: enriched,
      employees: allEmployees,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Create a new holiday policy
// @route   POST /api/holidays/policies
// @access  Private/Admin
exports.createHolidayPolicy = async (req, res) => {
  try {
    await ensureMultiPolicyIndex();
    const companyId = req.tenant.companyId;
    await ensureDefaultPolicy(companyId);

    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: 'Holiday policy name is required' });
    }

    const policy = await HolidayPolicy.create({
      companyId,
      name,
      description,
      isDefault: false,
      status: 'active',
    });

    res.status(201).json({ success: true, data: policy });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(400).json({ success: false, message: 'A holiday policy with this name already exists' });
    }
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Update a holiday policy
// @route   PUT /api/holidays/policies/:policyId
// @access  Private/Admin
exports.updateHolidayPolicy = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const { policyId } = req.params;
    const policy = await HolidayPolicy.findOne({ _id: policyId, companyId });
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Holiday policy not found' });
    }
    if (req.body?.name !== undefined) {
      const trimmed = String(req.body.name || '').trim();
      if (!trimmed) return res.status(400).json({ success: false, message: 'Policy name cannot be empty' });
      policy.name = trimmed;
    }
    if (req.body?.description !== undefined) {
      policy.description = String(req.body.description || '').trim();
    }
    await policy.save();
    res.status(200).json({ success: true, data: policy });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(400).json({ success: false, message: 'A holiday policy with this name already exists' });
    }
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Delete a custom holiday policy (unassigns employees back to Office Default)
// @route   DELETE /api/holidays/policies/:policyId
// @access  Private/Admin
exports.deleteHolidayPolicy = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const { policyId } = req.params;
    const policy = await HolidayPolicy.findOne({ _id: policyId, companyId });
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Holiday policy not found' });
    }
    if (policy.isDefault) {
      return res.status(400).json({ success: false, message: 'Cannot delete the Office Default holiday policy' });
    }

    await Promise.all([
      User.updateMany({ companyId, holidayPolicyId: policy._id }, { $set: { holidayPolicyId: null } }),
      Holiday.deleteMany({ companyId, holidayPolicyId: policy._id }),
      HolidayPolicy.deleteOne({ _id: policy._id }),
    ]);

    res.status(200).json({ success: true, message: 'Holiday policy deleted and assigned employees moved to Office Default' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Assign employees to a holiday policy
// @route   PUT /api/holidays/policies/:policyId/employees
// @access  Private/Admin
exports.assignHolidayPolicyEmployees = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const { policyId } = req.params;
    const policy = await HolidayPolicy.findOne({ _id: policyId, companyId }).lean();
    if (!policy) {
      return res.status(404).json({ success: false, message: 'Holiday policy not found' });
    }

    const rawIds = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds : [];
    const validIds = rawIds
      .filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
      .map((id) => new mongoose.Types.ObjectId(String(id)));

    if (policy.isDefault) {
      // Setting employees to Office Default sets their holidayPolicyId to null
      if (validIds.length > 0) {
        await User.updateMany(
          { companyId, _id: { $in: validIds } },
          { $set: { holidayPolicyId: null } }
        );
      }
    } else {
      // Unassign employees who were previously in this custom policy but removed
      await User.updateMany(
        { companyId, holidayPolicyId: policy._id, _id: { $nin: validIds } },
        { $set: { holidayPolicyId: null } }
      );
      // Assign selected employees exclusively to this custom policy
      if (validIds.length > 0) {
        await User.updateMany(
          { companyId, _id: { $in: validIds } },
          { $set: { holidayPolicyId: policy._id } }
        );
      }
    }

    res.status(200).json({
      success: true,
      message: `Updated employee assignments for "${policy.name}"`,
      assignedCount: validIds.length,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Get holidays (scoped to policyId for Admin, or strictly to employee's assigned holidayPolicyId for employees)
// @route   GET /api/holidays
// @access  Private
exports.getHolidays = async (req, res) => {
  try {
    const companyId = req.tenant.companyId;
    const roleLower = String(req.user?.role || '').toLowerCase();
    const isAdmin = ['admin', 'company_admin', 'superadmin', 'hr'].includes(roleLower) || Boolean(req.user?.isSuperAdmin);

    let query;
    if (req.query.policyId) {
      const defaultPolicyId = await resolveDefaultPolicyId(companyId);
      query = buildHolidayQueryForPolicy(companyId, req.query.policyId, defaultPolicyId);
    } else if (!isAdmin) {
      // Employees strictly receive ONLY their assigned holiday policy's active holidays
      query = await getHolidayQueryForUser(companyId, req.user, { status: 'active' });
    } else {
      query = { companyId };
    }

    const holidays = await Holiday.find(query)
      .populate('holidayPolicyId', 'name isDefault')
      .sort('holiday_date');
    res.status(200).json({ success: true, count: holidays.length, data: holidays });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Create holiday
// @route   POST /api/holidays
// @access  Private/Admin
exports.createHoliday = async (req, res) => {
  try {
    await ensureMultiPolicyIndex();
    const companyId = req.tenant.companyId;
    const defaultPolicyId = await resolveDefaultPolicyId(companyId);
    const rawPolicyId = toIdStr(req.body?.holidayPolicyId);
    const resolvedPolicyId =
      rawPolicyId && mongoose.Types.ObjectId.isValid(rawPolicyId) && rawPolicyId !== defaultPolicyId
        ? rawPolicyId
        : (defaultPolicyId || null);

    const holiday = await Holiday.create({
      ...req.body,
      companyId,
      holidayPolicyId: resolvedPolicyId,
    });
    res.status(201).json({ success: true, data: holiday });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Update holiday
// @route   PUT /api/holidays/:id
// @access  Private/Admin
exports.updateHoliday = async (req, res) => {
  try {
    await ensureMultiPolicyIndex();
    const companyId = req.tenant.companyId;
    const updateBody = { ...req.body };
    if ('holidayPolicyId' in updateBody) {
      const defaultPolicyId = await resolveDefaultPolicyId(companyId);
      const rawPolicyId = toIdStr(updateBody.holidayPolicyId);
      updateBody.holidayPolicyId =
        rawPolicyId && mongoose.Types.ObjectId.isValid(rawPolicyId) && rawPolicyId !== defaultPolicyId
          ? rawPolicyId
          : (defaultPolicyId || null);
    }

    const holiday = await Holiday.findOneAndUpdate(
      { _id: req.params.id, companyId },
      updateBody,
      { new: true, runValidators: true }
    );
    if (!holiday) return res.status(404).json({ success: false, message: 'Holiday not found' });
    res.status(200).json({ success: true, data: holiday });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Delete holiday
// @route   DELETE /api/holidays/:id
// @access  Private/Admin
exports.deleteHoliday = async (req, res) => {
  try {
    const holiday = await Holiday.findOneAndDelete({ _id: req.params.id, companyId: req.tenant.companyId });
    if (!holiday) return res.status(404).json({ success: false, message: 'Holiday not found' });
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// @desc    Import holidays from JSON (supports optional ?policyId= or { holidays, holidayPolicyId })
// @route   POST /api/holidays/import
// @access  Private/Admin
exports.importHolidays = async (req, res) => {
  try {
    await ensureMultiPolicyIndex();
    const companyId = req.tenant.companyId;
    const defaultPolicyId = await resolveDefaultPolicyId(companyId);
    const holidays = Array.isArray(req.body) ? req.body : req.body?.holidays;
    const rawPolicyId = toIdStr(req.query?.policyId || req.body?.holidayPolicyId);
    const resolvedPolicyId =
      rawPolicyId && mongoose.Types.ObjectId.isValid(rawPolicyId) && rawPolicyId !== defaultPolicyId
        ? rawPolicyId
        : (defaultPolicyId || null);

    if (!Array.isArray(holidays)) {
      return res.status(400).json({ success: false, message: 'Please provide an array of holidays' });
    }
    const createdHolidays = await Holiday.insertMany(
      holidays.map((holiday) => ({
        ...holiday,
        companyId,
        holidayPolicyId: toIdStr(holiday.holidayPolicyId) || resolvedPolicyId,
      }))
    );
    res.status(201).json({ success: true, count: createdHolidays.length, data: createdHolidays });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};
