const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const parseDateSafe = (value) => {
  if (!value) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    // Preserve local calendar date for YYYY-MM-DD strings without UTC timezone shift
    const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (isoDateOnly) {
      const y = parseInt(isoDateOnly[1], 10);
      const m = parseInt(isoDateOnly[2], 10) - 1;
      const d = parseInt(isoDateOnly[3], 10);
      const dt = new Date(y, m, d);
      return isNaN(dt.getTime()) ? null : dt;
    }
  }
  const dt = new Date(value);
  return isNaN(dt.getTime()) ? null : dt;
};

/**
 * Formats a date in Indian DD-MMM-YYYY format (e.g., "19-Dec-2026").
 */
export const formatIndianDate = (value, fallback = 'N/A') => {
  const dt = parseDateSafe(value);
  if (!dt) return fallback;
  const dd = String(dt.getDate()).padStart(2, '0');
  const mmm = MONTHS_SHORT[dt.getMonth()];
  const yyyy = dt.getFullYear();
  return `${dd}-${mmm}-${yyyy}`;
};

/**
 * Formats a date and time in Indian DD-MMM-YYYY, hh:mm AM/PM format (e.g., "19-Dec-2026, 02:30 PM").
 */
export const formatIndianDateTime = (value, fallback = 'N/A') => {
  const dt = parseDateSafe(value);
  if (!dt) return fallback;
  const datePart = formatIndianDate(dt, fallback);
  let hours = dt.getHours();
  const minutes = String(dt.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const hh = String(hours).padStart(2, '0');
  return `${datePart}, ${hh}:${minutes} ${ampm}`;
};

export default {
  formatIndianDate,
  formatIndianDateTime,
};
