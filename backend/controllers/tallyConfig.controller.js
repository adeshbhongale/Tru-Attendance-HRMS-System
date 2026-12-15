const TallyConfiguration = require('../models/TallyConfiguration');
const {
  FALLBACK_TALLY_URL,
  normalizeUrl,
  isValidHttpUrl,
  testTallyConnection,
  invalidateTallyConfigCache,
} = require('../services/tallyConfigService');

// @desc    Get Tally configuration for current company
// @route   GET /api/tally-config
// @access  Private
exports.getTallyConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const config = await TallyConfiguration.findOne({ companyId }).lean();

    return res.status(200).json({
      success: true,
      configured: Boolean(config),
      data: config || {
        companyId,
        tallyUrl: FALLBACK_TALLY_URL,
        companyName: '',
        companyGuid: '',
        periodFrom: '',
        periodTo: '',
        isActive: true,
        lastStatus: 'unknown',
        lastCheckedAt: null,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Test a Tally URL (online/offline) and fetch open companies + current period
// @route   POST /api/tally-config/test
// @access  Private/Admin
exports.testTallyUrl = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const requestedUrl = req.body?.tallyUrl;
    const existing = !requestedUrl ? await TallyConfiguration.findOne({ companyId }).lean() : null;
    const targetUrl = requestedUrl || existing?.tallyUrl || FALLBACK_TALLY_URL;

    const result = await testTallyConnection(targetUrl);

    if (companyId) {
      await TallyConfiguration.updateOne(
        { companyId },
        { $set: { lastStatus: result.online ? 'online' : 'offline', lastCheckedAt: new Date() } }
      ).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Save / update Tally configuration for current company
// @route   POST /api/tally-config
// @access  Private/Admin
exports.upsertTallyConfig = async (req, res) => {
  try {
    const companyId = req.tenant?.companyId;
    const {
      tallyUrl,
      companyName = '',
      companyGuid = '',
      periodFrom = '',
      periodTo = '',
      isActive = true,
      lastStatus,
    } = req.body || {};

    const cleanUrl = normalizeUrl(tallyUrl);
    if (!isValidHttpUrl(cleanUrl)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid Tally URL starting with http:// or https://',
      });
    }

    if (!String(companyName).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please select or enter the Tally Company Name',
      });
    }

    if (periodFrom && periodTo && periodFrom > periodTo) {
      return res.status(400).json({
        success: false,
        message: 'Period From date cannot be after Period To date',
      });
    }

    const updateDoc = {
      companyId,
      tallyUrl: cleanUrl,
      companyName: String(companyName).trim(),
      companyGuid: String(companyGuid || '').trim(),
      periodFrom: String(periodFrom || '').trim(),
      periodTo: String(periodTo || '').trim(),
      isActive: Boolean(isActive),
      updatedBy: req.user?.id || undefined,
    };
    if (lastStatus === 'online' || lastStatus === 'offline') {
      updateDoc.lastStatus = lastStatus;
      updateDoc.lastCheckedAt = new Date();
    }

    const saved = await TallyConfiguration.findOneAndUpdate(
      { companyId },
      { $set: updateDoc },
      { new: true, upsert: true, runValidators: true }
    );

    invalidateTallyConfigCache(companyId);

    return res.status(200).json({
      success: true,
      message: 'Tally configuration saved successfully',
      data: saved,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};
