const mongoose = require('mongoose');
const CompanyExecutiveConfig = require('../models/CompanyExecutiveConfig');
const User = require('../models/User');

const INACTIVE_STATUSES = ['INACTIVE', 'inactive', 'DISABLED', 'TERMINATED', 'SUSPENDED', 'LOCKED'];
const USER_SELECT = 'name employeeIdCode department designation email mobile role roleCode status companyId company levelRef';

const toOid = (id) => {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId || id._bsontype === 'ObjectId') return id;
  const raw = typeof id === 'object' ? (id._id || id.id || null) : id;
  if (!raw) return null;
  if (raw instanceof mongoose.Types.ObjectId || raw._bsontype === 'ObjectId') return raw;
  const str = String(raw).trim();
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
};

const isActiveUser = (u) => Boolean(u && u._id && !INACTIVE_STATUSES.includes(String(u.status || '')));

const belongsToCompany = (emp, companyId) => {
  const cid = toOid(companyId);
  if (!emp || !cid) return false;
  const empComp = toOid(emp.companyId) || toOid(emp.company);
  return Boolean(empComp && String(empComp) === String(cid));
};

/**
 * Load the populated executive leadership record (CEO, CFO, Default VP, Departmental VPs)
 * for a company. Falls back to ExpenseFinanceHead for CFO only if no CompanyExecutiveConfig
 * document has been created yet.
 */
async function getCompanyLeadership(companyId) {
  const cid = toOid(companyId);
  if (!cid) {
    return {
      configured: false,
      companyId: null,
      ceo: null,
      cfo: null,
      defaultVp: null,
      departmentalVps: [],
      crossVpApprovals: [],
      updatedAt: null,
      updatedByName: '',
    };
  }

  const doc = await CompanyExecutiveConfig.findOne({ companyId: cid })
    .populate('ceo', USER_SELECT)
    .populate('cfo', USER_SELECT)
    .populate('defaultVp', USER_SELECT)
    .populate('departmentalVps.vp', USER_SELECT)
    .populate('departmentalVps.departmentId', 'name prefix status')
    .populate('crossVpApprovals.vp', USER_SELECT)
    .populate('crossVpApprovals.approverVps', USER_SELECT)
    .lean();

  if (!doc) {
    // Graceful fallback for legacy CFO in ExpenseFinanceHead until saved in Admin Console
    let legacyCfo = null;
    try {
      const ExpenseFinanceHead = mongoose.models.ExpenseFinanceHead
        || require('../modules/hr/expense/models/ExpenseFinanceHead');
      const fh = await ExpenseFinanceHead.findOne({ companyId: cid })
        .populate('employee', USER_SELECT)
        .lean();
      if (fh?.employee && isActiveUser(fh.employee) && belongsToCompany(fh.employee, cid)) {
        legacyCfo = fh.employee;
      }
    } catch (_) {}

    return {
      configured: false,
      companyId: cid,
      ceo: null,
      cfo: legacyCfo,
      defaultVp: null,
      departmentalVps: [],
      crossVpApprovals: [],
      updatedAt: null,
      updatedByName: '',
    };
  }

  const validEmp = (u) => (isActiveUser(u) && belongsToCompany(u, cid) ? u : null);
  const departmentalVps = (Array.isArray(doc.departmentalVps) ? doc.departmentalVps : [])
    .map((entry) => {
      const vpUser = validEmp(entry.vp);
      const deptObj = entry.departmentId && typeof entry.departmentId === 'object' ? entry.departmentId : null;
      return {
        departmentId: deptObj ? deptObj._id : (entry.departmentId || null),
        departmentName: deptObj?.name || entry.departmentName || '',
        vp: vpUser,
      };
    })
    .filter((entry) => entry.departmentName && entry.vp);

  const crossVpApprovals = (Array.isArray(doc.crossVpApprovals) ? doc.crossVpApprovals : [])
    .map((entry) => {
      const vpUser = validEmp(entry.vp);
      if (!vpUser) return null;
      const seen = new Set([String(vpUser._id)]);
      const approverVps = (Array.isArray(entry.approverVps) ? entry.approverVps : [])
        .map((u) => validEmp(u))
        .filter((u) => {
          if (!u || seen.has(String(u._id))) return false;
          seen.add(String(u._id));
          return true;
        });
      return approverVps.length > 0 ? { vp: vpUser, approverVps } : null;
    })
    .filter(Boolean);

  return {
    configured: true,
    companyId: cid,
    ceo: validEmp(doc.ceo),
    cfo: validEmp(doc.cfo),
    defaultVp: validEmp(doc.defaultVp),
    departmentalVps,
    crossVpApprovals,
    updatedAt: doc.updatedAt || null,
    updatedByName: doc.updatedByName || '',
  };
}

async function getCompanyCeo(companyId) {
  const leadership = await getCompanyLeadership(companyId);
  return leadership.ceo || null;
}

async function getCompanyCfo(companyId) {
  const leadership = await getCompanyLeadership(companyId);
  return leadership.cfo || null;
}

async function getDepartmentalVp(companyId, departmentNameOrId = '') {
  const leadership = await getCompanyLeadership(companyId);
  const key = String(departmentNameOrId || '').trim();
  if (key && leadership.departmentalVps.length > 0) {
    const keyLower = key.toLowerCase();
    const match = leadership.departmentalVps.find(
      (d) => (d.departmentId && String(d.departmentId) === key)
        || String(d.departmentName || '').trim().toLowerCase() === keyLower
    );
    if (match?.vp) return match.vp;
  }
  return leadership.defaultVp || null;
}

function getCrossApproversForVp(leadership, vpUserOrId) {
  const vpId = vpUserOrId && typeof vpUserOrId === 'object' ? String(vpUserOrId._id || vpUserOrId.id || '') : String(vpUserOrId || '');
  if (!vpId || !leadership || !Array.isArray(leadership.crossVpApprovals)) return [];
  const entry = leadership.crossVpApprovals.find((row) => row?.vp && String(row.vp._id) === vpId);
  return Array.isArray(entry?.approverVps) ? entry.approverVps : [];
}

async function getAllCompanyVps(companyId) {
  const leadership = await getCompanyLeadership(companyId);
  const byId = new Map();
  if (leadership.defaultVp?._id) byId.set(String(leadership.defaultVp._id), leadership.defaultVp);
  (leadership.departmentalVps || []).forEach((d) => {
    if (d.vp?._id) byId.set(String(d.vp._id), d.vp);
  });
  (leadership.crossVpApprovals || []).forEach((row) => {
    if (row.vp?._id) byId.set(String(row.vp._id), row.vp);
    (row.approverVps || []).forEach((u) => {
      if (u?._id) byId.set(String(u._id), u);
    });
  });
  return Array.from(byId.values());
}

async function getAllLeadershipUserIds(companyId) {
  const leadership = await getCompanyLeadership(companyId);
  const ids = new Set();
  if (leadership.ceo?._id) ids.add(String(leadership.ceo._id));
  if (leadership.cfo?._id) ids.add(String(leadership.cfo._id));
  if (leadership.defaultVp?._id) ids.add(String(leadership.defaultVp._id));
  (leadership.departmentalVps || []).forEach((d) => {
    if (d.vp?._id) ids.add(String(d.vp._id));
  });
  return Array.from(ids);
}

async function isConfiguredCeo(userId, companyId) {
  const uid = toOid(userId);
  if (!uid) return false;
  const ceo = await getCompanyCeo(companyId);
  return Boolean(ceo && String(ceo._id) === String(uid));
}

async function isConfiguredCfo(userId, companyId) {
  const uid = toOid(userId);
  if (!uid) return false;
  const cfo = await getCompanyCfo(companyId);
  return Boolean(cfo && String(cfo._id) === String(uid));
}

async function isConfiguredVp(userId, companyId) {
  const uid = toOid(userId);
  if (!uid) return false;
  const vps = await getAllCompanyVps(companyId);
  return vps.some((v) => String(v._id) === String(uid));
}

/**
 * Sync the company's CFO selection into ExpenseFinanceHead so existing Expense CFO
 * workflows, toggles, and audit previews always reflect the Office Setup CFO.
 */
async function syncFinanceHeadFromCfo(companyId, cfoUser, actor = null) {
  const cid = toOid(companyId);
  if (!cid) return;
  try {
    const ExpenseFinanceHead = mongoose.models.ExpenseFinanceHead
      || require('../modules/hr/expense/models/ExpenseFinanceHead');
    if (!cfoUser || !cfoUser._id) {
      await ExpenseFinanceHead.deleteOne({ companyId: cid });
      return;
    }
    const existing = await ExpenseFinanceHead.findOne({ companyId: cid }).lean();
    await ExpenseFinanceHead.findOneAndUpdate(
      { companyId: cid },
      {
        $set: {
          companyId: cid,
          company: cid,
          employee: cfoUser._id,
          employeeName: cfoUser.name || '',
          applyOnFullPayment: existing?.applyOnFullPayment !== undefined ? existing.applyOnFullPayment : true,
          applicableClaimTypes: Array.isArray(existing?.applicableClaimTypes) && existing.applicableClaimTypes.length
            ? existing.applicableClaimTypes
            : ['STOCK_PURCHASE'],
          updatedBy: actor?._id || null,
          updatedByName: actor?.name || '',
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (_) {}
}

/**
 * Validate that an employeeId belongs to `companyId` and is an active non-superadmin user.
 */
async function findSelectableExecutive(companyId, employeeId) {
  const cid = toOid(companyId);
  const eid = toOid(employeeId);
  if (!cid || !eid) return null;
  return User.findOne({
    _id: eid,
    $or: [{ companyId: cid }, { company: cid }],
    status: { $nin: INACTIVE_STATUSES },
    role: { $nin: ['superadmin', 'super_admin', 'TCSA1'] },
  }).select(USER_SELECT).lean();
}

module.exports = {
  getCompanyLeadership,
  getCompanyCeo,
  getCompanyCfo,
  getDepartmentalVp,
  getCrossApproversForVp,
  getAllCompanyVps,
  getAllLeadershipUserIds,
  isConfiguredCeo,
  isConfiguredCfo,
  isConfiguredVp,
  syncFinanceHeadFromCfo,
  findSelectableExecutive,
  toOid,
};
