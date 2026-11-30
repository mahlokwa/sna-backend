export function schoolDate(offset = 0, now = new Date()) {
  const date = new Date(now.getTime() + 2 * 3600000);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
export function transitionAllowed(from, to) {
  return ({ booked: ['accepted', 'rejected', 'cancelled'], accepted: ['cancelled', 'completed'], confirmed: ['cancelled', 'completed'] }[from] || []).includes(to);
}
export const returnsLesson = status => ['rejected', 'cancelled'].includes(status);
export const normalizeName = name => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
export function slotTime(value) {
  const match = /^(0?[1-9]|1[0-2]):(00|30) (AM|PM)$/.exec(value || '');
  if (!match) return null;
  const hour = Number(match[1]) % 12 + (match[3] === 'PM' ? 12 : 0);
  const minutes = hour * 60 + Number(match[2]);
  if (minutes < 420 || minutes > 1020) return null;
  return { start: `${String(hour).padStart(2, '0')}:${match[2]}`, end: `${String(Math.floor((minutes + 30) / 60)).padStart(2, '0')}:${String((minutes + 30) % 60).padStart(2, '0')}` };
}

export const availabilityDates = (now = new Date()) => Array.from({ length: 7 }, (_, i) => schoolDate(i + 1, now));
export const lessonSlots = () => Array.from({ length: 21 }, (_, i) => {
  const minutes = 420 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});
export function bookingViewRange(view, now = new Date()) {
  const today = schoolDate(0, now), month = today.slice(0, 7) + '-01';
  const ranges = { today: { from: today, through: today }, upcoming: { from: schoolDate(1, now) },
    past: { from: month, before: today }, archive: { before: month } };
  return Object.hasOwn(ranges, view) ? ranges[view] : undefined;
}
