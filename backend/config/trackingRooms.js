/**
 * Opt-in live tracking rooms.
 * Admin pages join these only while they are open, so GPS updates are sent
 * to nobody when nobody is watching.
 */
const dashboardRoom = (companyId) => `company:${companyId}:tracking:dashboard`;
const userRoom = (companyId, userId) => `company:${companyId}:tracking:user:${userId}`;

const roomSize = (io, room) => io?.sockets?.adapter?.rooms?.get(room)?.size || 0;

module.exports = { dashboardRoom, userRoom, roomSize };
