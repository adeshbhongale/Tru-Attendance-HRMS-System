const crypto = require('crypto');

/**
 * In-memory registry of connected Local Windows Tally Bridge Agents per companyId.
 * Agents authenticate over Socket.IO, register with `tally_agent:register`, send
 * periodic `tally_agent:heartbeat`, and execute local Port 9000 XML requests via
 * `tally_agent:xml_request` / `tally_agent:xml_response`.
 */
const agentRegistry = new Map(); // companyIdStr -> { socket, agentId, connectedAt, lastHeartbeatAt, hostInfo }
const pendingRequests = new Map(); // requestId -> { resolve, reject, timer }

const HEARTBEAT_TTL_MS = Number(process.env.TALLY_AGENT_HEARTBEAT_TTL_MS) || 90000;

function registerTallyAgent(socket, { companyId, agentId, hostInfo = {} } = {}) {
  const key = companyId ? String(companyId) : '__default__';
  agentRegistry.set(key, {
    socket,
    agentId: agentId || socket.id,
    companyId: key,
    connectedAt: new Date(),
    lastHeartbeatAt: new Date(),
    hostInfo,
  });
  return { registered: true, companyId: key, agentId: agentId || socket.id };
}

function recordTallyAgentHeartbeat(companyId) {
  const key = companyId ? String(companyId) : '__default__';
  const entry = agentRegistry.get(key);
  if (entry) {
    entry.lastHeartbeatAt = new Date();
  }
}

function unregisterTallyAgentBySocket(socketId) {
  for (const [key, entry] of agentRegistry.entries()) {
    if (entry.socket?.id === socketId) {
      agentRegistry.delete(key);
    }
  }
}

function getOnlineTallyAgent(companyId) {
  const key = companyId ? String(companyId) : '__default__';
  const entry = agentRegistry.get(key) || agentRegistry.get('__default__');
  if (!entry || !entry.socket || !entry.socket.connected) return null;
  if (Date.now() - entry.lastHeartbeatAt.getTime() > HEARTBEAT_TTL_MS) {
    return null;
  }
  return entry;
}

function isTallyAgentOnline(companyId) {
  return Boolean(getOnlineTallyAgent(companyId));
}

function getTallyAgentStatus(companyId) {
  const entry = getOnlineTallyAgent(companyId);
  if (!entry) {
    return { online: false, transport: 'direct_http', agentId: null, lastHeartbeatAt: null };
  }
  return {
    online: true,
    transport: 'websocket_bridge',
    agentId: entry.agentId,
    connectedAt: entry.connectedAt,
    lastHeartbeatAt: entry.lastHeartbeatAt,
    hostInfo: entry.hostInfo || {},
  };
}

function handleAgentXmlResponse({ requestId, ok, data, error } = {}) {
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingRequests.delete(requestId);
  if (ok) {
    pending.resolve(data);
  } else {
    const err = new Error(error || 'Local Tally Bridge Agent XML request failed.');
    err.code = 'TALLY_BRIDGE_ERROR';
    pending.reject(err);
  }
}

/**
 * Send XML payload to Local Windows Tally Bridge Agent over Secure WebSocket.
 */
function sendXmlViaTallyAgent(companyId, xmlPayload, { tallyUrl = 'http://localhost:9000', timeoutMs = 6000 } = {}) {
  const agent = getOnlineTallyAgent(companyId);
  if (!agent) {
    const err = new Error('Local Windows Tally Bridge Agent is offline.');
    err.code = 'TALLY_AGENT_OFFLINE';
    return Promise.reject(err);
  }

  const requestId = crypto.randomUUID ? crypto.randomUUID() : `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      const err = new Error(`Tally Bridge Agent request timed out after ${timeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timer });
    agent.socket.emit('tally_agent:xml_request', {
      requestId,
      tallyUrl,
      xmlPayload,
      timeoutMs,
    });
  });
}

function attachTallyBridgeSocketHandlers(socket) {
  socket.on('tally_agent:register', (payload = {}, ack) => {
    const compId = payload.companyId || socket.user?.companyId || '__default__';
    const res = registerTallyAgent(socket, {
      companyId: compId,
      agentId: payload.agentId || socket.id,
      hostInfo: payload.hostInfo || {},
    });
    if (typeof ack === 'function') ack({ success: true, ...res });
  });

  socket.on('tally_agent:heartbeat', (payload = {}) => {
    const compId = payload.companyId || socket.user?.companyId || '__default__';
    recordTallyAgentHeartbeat(compId);
  });

  socket.on('tally_agent:xml_response', (payload = {}) => {
    handleAgentXmlResponse(payload);
  });

  socket.on('disconnect', () => {
    unregisterTallyAgentBySocket(socket.id);
  });
}

module.exports = {
  registerTallyAgent,
  recordTallyAgentHeartbeat,
  unregisterTallyAgentBySocket,
  getOnlineTallyAgent,
  isTallyAgentOnline,
  getTallyAgentStatus,
  handleAgentXmlResponse,
  sendXmlViaTallyAgent,
  attachTallyBridgeSocketHandlers,
};
