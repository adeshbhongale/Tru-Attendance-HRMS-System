import { io } from 'socket.io-client';

const rawApiUrl = import.meta.env.VITE_API_URL || '';
const cleanApiUrl = rawApiUrl.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
const SOCKET_URL = cleanApiUrl ? cleanApiUrl.replace('/api', '') : 'http://localhost:5000';

const getToken = () => localStorage.getItem('token') || localStorage.getItem('adminToken') || '';
const getSelectedCompanyId = () => localStorage.getItem('selectedCompanyId') || '';

// Token + selected company the current connection authenticated with. The socket
// connects on app load (often on the login page with no token), and login navigates
// without a page reload, so we must reconnect once a token or company selection changes.
let connectedToken = null;
let connectedCompanyId = null;

const socket = io(SOCKET_URL, {
  autoConnect: true,
  reconnection: true,
  reconnectionAttempts: 10,
  reconnectionDelay: 1000,
  transports: ['websocket', 'polling'],
  auth: (cb) => {
    connectedToken = getToken();
    connectedCompanyId = getSelectedCompanyId();
    cb({ token: connectedToken, companyId: connectedCompanyId });
  }
});

socket.on('connect_error', (err) => {
  if (err?.message === 'Authentication failed' || err?.message === 'Authentication required') {
    socket.disconnect();
  }
});

/**
 * Reconnect if the stored token or selected company differs from what this
 * connection authenticated with (e.g. right after login or company switch).
 */
export const ensureSocketAuth = () => {
  const token = getToken();
  const companyId = getSelectedCompanyId();
  if (token && (token !== connectedToken || companyId !== connectedCompanyId)) {
    socket.disconnect();
    socket.connect();
  } else if (token && !socket.connected && !socket.active) {
    socket.connect();
  }
};

/**
 * Join an opt-in live tracking room while a page is open.
 * Re-joins automatically after reconnects. Returns a cleanup function.
 * @param {'dashboard'|'user'} kind
 * @param {string} [userId] - required when kind is 'user'
 */
export const subscribeTracking = (kind, userId) => {
  const getPayload = () => {
    const companyId = getSelectedCompanyId() || undefined;
    return kind === 'user' ? { userId, companyId } : (companyId ? { companyId } : undefined);
  };
  const join = () => socket.emit(`tracking:subscribe_${kind}`, getPayload());
  socket.on('connect', join);
  ensureSocketAuth();
  if (socket.connected) join();
  return () => {
    socket.off('connect', join);
    socket.emit(`tracking:unsubscribe_${kind}`, getPayload());
  };
};

export default socket;
