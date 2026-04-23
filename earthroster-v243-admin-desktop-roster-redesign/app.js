const STORAGE_KEY = 'earthroster-v186-login-roster-mobile-leftnav';
const HOURLY_RATE = 35;
const app = document.getElementById('app');
const URL_PARAMS = new URLSearchParams(window.location.search);
const PREVIEW_MODE = URL_PARAMS.has('preview');

const REMOTE_SYNC_ENDPOINT = '/.netlify/functions/app-state';
const REMOTE_SYNC_ENABLED = !PREVIEW_MODE && typeof location !== 'undefined' && /^https?:$/i.test(location.protocol);
const REMOTE_SYNC_KEYS = ['company','users','clients','shifts','clockRecords','clockApprovals','manualRequests','documents','alerts','alertReadByUser','threads','sharedUpdatedAt'];
let remoteSyncPushTimer = null;
let remoteSyncHydrating = false;
let remoteSyncBootstrapped = false;
let remoteSyncInflight = false;

const STORAGE = (() => {
  try {
    const probe = '__earthroster_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    const memory = {};
    return {
      getItem(key) { return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null; },
      setItem(key, value) { memory[key] = String(value); },
      removeItem(key) { delete memory[key]; },
      clear() { Object.keys(memory).forEach(key => delete memory[key]); }
    };
  }
})();

if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = function (value) {
    return JSON.parse(JSON.stringify(value));
  };
}

function melbourneDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const get = (type) => parts.find(p => p.type === type)?.value || '';
  return { year: get('year'), month: get('month'), day: get('day') };
}

function todayISO() {
  const { year, month, day } = melbourneDateParts(new Date());
  return `${year}-${month}-${day}`;
}
function parseIsoDate(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number);
  return {
    year: Number.isFinite(year) ? year : 1970,
    month: Number.isFinite(month) ? month : 1,
    day: Number.isFinite(day) ? day : 1
  };
}
function isoFromUtcDate(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}
function isoToUtcDate(iso, hour = 12) {
  const { year, month, day } = parseIsoDate(iso);
  return new Date(Date.UTC(year, month - 1, day, hour, 0, 0));
}
function addDays(iso, days) {
  const d = isoToUtcDate(iso, 12);
  d.setUTCDate(d.getUTCDate() + days);
  return isoFromUtcDate(d);
}
function isoDayDiff(a, b) {
  const left = isoToUtcDate(a, 12).getTime();
  const right = isoToUtcDate(b, 12).getTime();
  return Math.round((left - right) / 86400000);
}
function startOfWeek(iso = todayISO()) {
  const d = isoToUtcDate(iso, 12);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - day + 1);
  return isoFromUtcDate(d);
}
function endOfWeek(iso = todayISO()) {
  return addDays(startOfWeek(iso), 6);
}
function fmtDate(iso) {
  try { return isoToUtcDate(iso, 12).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' }); }
  catch { return iso; }
}
function fmtFullDate(iso) {
  try { return isoToUtcDate(iso, 12).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' }); }
  catch { return iso; }
}
function fmtTime(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  const date = new Date();
  date.setHours(h || 0, m || 0, 0, 0);
  return date.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
}
function fmtTimeDisplay(t) {
  if (!t) return '--:--';
  const [h, m] = String(t).split(':').map(Number);
  const date = new Date();
  date.setHours(h || 0, m || 0, 0, 0);
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
}
function fmtUsDateDisplay(iso) {
  if (!iso) return '';
  const [year, month, day] = String(iso).split('-');
  if (!year || !month || !day) return iso;
  return `${month}/${day}/${year}`;
}
function fmtDateTime(dt) {
  try {
    const d = new Date(dt);
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' }) + ' ' + d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Melbourne' }).toLowerCase();
  } catch { return dt; }
}

function minsBetween(start, end) {
  const [sh, sm] = String(start).split(':').map(Number);
  const [eh, em] = String(end).split(':').map(Number);
  return Math.max(0, ((eh * 60 + em) - (sh * 60 + sm)) || 0);
}
function fmtDuration(mins) {
  const h = Math.floor((mins || 0) / 60);
  const m = (mins || 0) % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}
function fmtClockFace(mins) {
  const total = Math.max(0, Math.round(mins || 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
function fmtLiveClockFaceFromIso(iso) {
  if (!iso) return '00:00:00';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
function fmtLiveDurationFromIso(iso, withSeconds = false) {
  if (!iso) return withSeconds ? '0h 00m 00s' : '0h 00m';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return withSeconds ? `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s` : `${hours}h ${String(minutes).padStart(2, '0')}m`;
}
function timeSlice(iso) {
  return String(iso || '').slice(11, 16);
}
function money(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}
function uid(prefix='id') {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`;
}
function esc(v='') {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function normalizePhone(value='') {
  return String(value || '').replace(/\D+/g, '');
}
function weekRangeLabel(base = todayISO()) {
  return `${fmtDate(startOfWeek(base))} – ${fmtDate(endOfWeek(base))}`;
}
function userMatchesIdentifier(user, identifier='') {
  const safeIdentifier = String(identifier || '').trim().toLowerCase();
  if (!safeIdentifier) return false;
  const safePhone = normalizePhone(identifier);
  return (user.email || '').toLowerCase() === safeIdentifier || (!!safePhone && normalizePhone(user.phone) === safePhone);
}
function requestNotificationAccess() {
  if (!state.notificationsEnabled || state.notificationsPrompted) return;
  state.notificationsPrompted = true;
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  saveState();
}

function showSystemNotification(title = '', body = '', tag = '') {
  if (!state.notificationsEnabled || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const note = new Notification(title || 'EarthRoster', { body: body || '', tag: tag || undefined, icon: 'icon-192.png' });
    note.onclick = () => { try { window.focus(); } catch {} };
  } catch {}
}

function createAlert(payload = {}) {
  const alert = { id: uid('alert'), createdAt: new Date().toISOString(), ...payload };
  state.alerts.unshift(alert);
  const user = currentUser();
  if (user && (alert.role === user.role || alert.role === 'all')) {
    if (user.role === 'admin' && (alert.kind === 'clock-approval' || alert.kind === 'manual-request')) {
      showSystemNotification(alert.previewTitle || 'Approval waiting', alert.previewBody || alert.text || '', alert.id);
    }
  }
  return alert;
}

function summarizeText(value = '', max = 88) {
  const safe = String(value || '').trim().replace(/\s+/g, ' ');
  if (!safe) return '';
  return safe.length > max ? `${safe.slice(0, max - 1)}…` : safe;
}

function clockApprovalSummary(entry = {}) {
  const timeLine = entry.clockIn && entry.clockOut ? `${fmtTime(timeSlice(entry.clockIn))} – ${fmtTime(timeSlice(entry.clockOut))}` : 'Shift times pending';
  const parts = [timeLine, fmtDuration(pendingClockMinutes(entry))];
  if (entry.kilometers) parts.push(`${Number(entry.kilometers)} km`);
  return parts.filter(Boolean).join(' · ');
}

function buildClockApprovalAlertPayload(user, approval, shift = null) {
  const jobName = approval.clientName || (shift ? clientNameForShift(shift) : clientById(approval.clientId)?.name || 'Shift');
  const previewBody = `${user.name} · ${jobName} · ${clockApprovalSummary(approval)}${approval.notes ? ` · ${summarizeText(approval.notes, 54)}` : ''}`;
  return {
    role: 'admin',
    kind: 'clock-approval',
    text: `${user.name} submitted ${jobName} for approval. ${clockApprovalSummary(approval)}${approval.notes ? ` · Note: ${summarizeText(approval.notes, 74)}` : ''}`,
    previewTitle: 'Clock approval waiting',
    previewBody,
    approvalId: approval.id,
    shiftId: approval.shiftId || '',
    userId: approval.userId
  };
}

function adminNotificationItems(user, limit = 4) {
  return alertsForUser(user).slice(0, limit);
}

function rangeTimes(step = 15) {
  const out = [];
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += step) {
      out.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return out;
}
const TIME_OPTIONS = rangeTimes(15);

const ADDRESS_BOOK = [
  '12 River Esplanade, Southbank VIC 3006',
  '25 Harbour Esplanade, Docklands VIC 3008',
  '28 Main Street, Point Cook VIC 3030',
  '9 Watton Street, Werribee VIC 3030',
  '56 High Street, Melton VIC 3337',
  '31 Derrimut Road, Tarneit VIC 3029',
  '20 Caroline Springs Boulevard, Caroline Springs VIC 3023',
  '18 Collins Street, Melbourne VIC 3000',
  '44 Clarendon Street, South Melbourne VIC 3205',
  '77 Acland Street, St Kilda VIC 3182',
  '115 Sydney Road, Brunswick VIC 3056',
  '75 Whitehorse Road, Box Hill VIC 3128'
];

const seedToday = todayISO();
const seedWeek = startOfWeek(seedToday);

const seed = {
  currentUserId: null,
  loginRole: 'admin',
  activeTab: 'home',
  clockView: 'main',
  reviewWeekAnchor: seedToday,
  clockSubmissionDraft: null,
  showClockSubmissionDetails: false,
  showAdminAlertTray: false,
  notificationsEnabled: true,
  notificationsPrompted: false,
  rosterDate: seedToday,
  rosterWeekAnchor: seedToday,
  selectedThreadId: 'team-all',
  mobileThreadOpen: false,
  showMoreMenu: false,
  showChatStarter: false,
  showAttachmentSheet: false,
  composerAttachments: [],
  uiMessage: '',
  modal: null,
  company: { name: 'EarthRoster', business: 'Scheduling Suite' },
  users: [
    { id: 'u1', role: 'admin', status: 'active', name: 'Sophie Westley', title: 'Founder / Admin', email: 'admin@earthroster.app', password: 'admin123', phone: '0423 224 305', address: 'Tarneit VIC', dateOfBirth: '1988-08-18', basicInfo: 'Employer account' },
    { id: 'u2', role: 'employee', status: 'active', name: 'Mary Johnson', title: 'Senior Cleaner', email: 'mary@earthroster.app', password: 'staff123', phone: '0400 111 111', address: 'Southbank VIC', dateOfBirth: '1992-04-21', basicInfo: 'NDIS and residential cleans' },
    { id: 'u3', role: 'employee', status: 'active', name: 'Samuel Brown', title: 'Field Support', email: 'samuel@earthroster.app', password: 'staff123', phone: '0400 222 222', address: 'Docklands VIC', dateOfBirth: '1990-11-03', basicInfo: 'Field support and supplies' },
    { id: 'u4', role: 'employee', status: 'active', name: 'Grace Lee', title: 'Team Lead', email: 'grace@earthroster.app', password: 'staff123', phone: '0400 333 333', address: 'Melbourne VIC', dateOfBirth: '1991-02-09', basicInfo: 'Team lead and quality checks' },
    { id: 'u5', role: 'employee', status: 'active', name: 'Emily Stone', title: 'Cleaner', email: 'emily@earthroster.app', password: 'staff123', phone: '0400 444 555', address: 'Werribee VIC', dateOfBirth: '1994-07-13', basicInfo: 'Residential cleans and support visits' }
  ],
  clients: [
    { id: 'c1', name: 'Nguyen Family', address: ADDRESS_BOOK[0], phone: '0401 121 212', email: 'nguyenfamily@example.com', notes: 'Deep clean + linen change' },
    { id: 'c2', name: 'Harbour Apartments', address: ADDRESS_BOOK[1], phone: '0402 222 333', email: 'ops@harbourapartments.example', notes: 'Support services and tidy-up' },
    { id: 'c3', name: 'Lewis Home', address: ADDRESS_BOOK[2], phone: '0403 333 444', email: 'lewishome@example.com', notes: 'Weekly recurring clean' },
    { id: 'c4', name: 'Hope Community Hub', address: ADDRESS_BOOK[3], phone: '0404 444 555', email: 'admin@hopehub.example', notes: 'Care support visit' },
    { id: 'c5', name: 'Bright Clinic', address: ADDRESS_BOOK[4], phone: '0405 555 666', email: 'bookings@brightclinic.example', notes: 'Morning service window' },
    { id: 'c6', name: 'Rose Family', address: ADDRESS_BOOK[5], phone: '0406 666 777', email: 'rosefamily@example.com', notes: 'Support service + supplies check' },
    { id: 'c7', name: 'Meadow Offices', address: ADDRESS_BOOK[6], phone: '0407 777 888', email: 'hello@meadowoffices.example', notes: 'Office clean' }
  ],
  shifts: [
    { id: 's1', clientId: 'c3', date: addDays(seedWeek, 0), start: '09:00', end: '13:00', theme: 'sand', employeeIds: ['u2', 'u4'], location: ADDRESS_BOOK[2], notes: 'Weekly recurring clean', status: 'Published' },
    { id: 's9', clientId: 'c2', date: addDays(seedWeek, 0), start: '13:30', end: '15:30', theme: 'gumleaf', employeeIds: ['u2'], location: ADDRESS_BOOK[1], notes: 'Afternoon apartment support clean', status: 'Published' },
    { id: 's10', clientId: 'c1', date: addDays(seedWeek, 0), start: '16:00', end: '18:00', theme: 'mauve', employeeIds: ['u2'], location: ADDRESS_BOOK[0], notes: 'Late residential refresh', status: 'Published' },
    { id: 's15', clientId: 'c7', date: addDays(seedWeek, 0), start: '18:30', end: '20:00', theme: 'sand', employeeIds: ['u2'], location: ADDRESS_BOOK[6], notes: 'Evening office reset', status: 'Published' },
    { id: 's11', clientId: 'c4', date: addDays(seedWeek, 0), start: '07:00', end: '09:00', theme: 'forest', employeeIds: ['u1'], location: ADDRESS_BOOK[3], notes: 'Admin support check-in', status: 'Published' },
    { id: 's12', clientId: 'c5', date: addDays(seedWeek, 0), start: '09:30', end: '11:00', theme: 'royal', employeeIds: ['u1'], location: ADDRESS_BOOK[4], notes: 'Clinic follow-up and quality review', status: 'Published' },
    { id: 's13', clientId: 'c7', date: addDays(seedWeek, 0), start: '11:30', end: '13:30', theme: 'gumleaf', employeeIds: ['u1'], location: ADDRESS_BOOK[6], notes: 'Office walkthrough and supply drop', status: 'Published' },
    { id: 's14', clientId: 'c6', date: addDays(seedWeek, 0), start: '14:00', end: '16:00', theme: 'dusty', employeeIds: ['u1'], location: ADDRESS_BOOK[5], notes: 'Client support visit', status: 'Published' },
    { id: 's2', clientId: 'c4', date: addDays(seedWeek, 1), start: '11:00', end: '16:00', theme: 'forest', employeeIds: ['u3'], location: ADDRESS_BOOK[3], notes: 'Care support visit', status: 'Published' },
    { id: 's3', clientId: 'c5', date: addDays(seedWeek, 2), start: '07:30', end: '11:30', theme: 'mauve', employeeIds: ['u2'], location: ADDRESS_BOOK[4], notes: 'Morning service window', status: 'Published' },
    { id: 's4', clientId: 'c1', date: addDays(seedWeek, 4), start: '09:00', end: '17:00', theme: 'charcoal', employeeIds: ['u2'], location: ADDRESS_BOOK[0], notes: 'Deep clean + linen change', status: 'Published' },
    { id: 's5', clientId: 'c7', date: addDays(seedWeek, 4), start: '09:30', end: '13:30', theme: 'gumleaf', employeeIds: ['u4'], location: ADDRESS_BOOK[6], notes: 'Office clean', status: 'Published' },
    { id: 's7', clientId: 'c2', date: addDays(seedWeek, 4), start: '11:00', end: '11:30', theme: 'mauve', employeeIds: ['u3'], location: ADDRESS_BOOK[1], notes: 'Clinic touch-up visit', status: 'Published' },
    { id: 's8', clientId: 'c6', date: addDays(seedWeek, 4), start: '13:00', end: '15:00', theme: 'royal', employeeIds: ['u5'], location: ADDRESS_BOOK[5], notes: 'Office reset and bins', status: 'Published' },
    { id: 's6', clientId: 'c4', date: addDays(seedWeek, 0), start: '11:00', end: '16:00', theme: 'forest', employeeIds: ['u5'], location: ADDRESS_BOOK[3], notes: 'Community clean and support visit', status: 'Published' }
  ],
  clockRecords: [
    { id: 'cr1', userId: 'u2', shiftId: 's1', clientId: 'c3', date: addDays(seedWeek, 0), clockIn: `${addDays(seedWeek, 0)}T09:02:00`, clockOut: `${addDays(seedWeek, 0)}T13:03:00`, location: ADDRESS_BOOK[2], source: 'roster' },
    { id: 'cr2', userId: 'u3', shiftId: 's2', clientId: 'c4', date: addDays(seedWeek, 1), clockIn: `${addDays(seedWeek, 1)}T11:01:00`, clockOut: `${addDays(seedWeek, 1)}T16:00:00`, location: ADDRESS_BOOK[3], source: 'roster' },
    { id: 'cr3', userId: 'u2', shiftId: null, clientId: 'c4', date: addDays(seedWeek, 1), clockIn: `${addDays(seedWeek, 1)}T16:30:00`, clockOut: `${addDays(seedWeek, 1)}T18:00:00`, location: ADDRESS_BOOK[3], source: 'manual-approved' }
  ],
  clockApprovals: [
    { id: 'ca1', userId: 'u2', shiftId: 's4', clientId: 'c1', date: addDays(seedWeek, 4), clockIn: `${addDays(seedWeek, 4)}T04:57:00`, clockOut: `${addDays(seedWeek, 4)}T04:57:00`, location: ADDRESS_BOOK[0], status: 'pending', source: 'clock-submitted' }
  ],
  manualRequests: [],
  documents: [
    { id: 'd1', userId: 'u2', type: 'Contract', name: 'Mary Johnson Contract.pdf', uploadedAt: `${seedToday}T10:20:00` }
  ],
  alerts: [
    { id: 'a1', role: 'admin', text: '1 manual clock request waiting for approval.', createdAt: `${seedToday}T09:00:00` },
    { id: 'a2', role: 'employee', text: 'Roster updated for Friday.', createdAt: `${seedToday}T08:15:00` }
  ],
  alertReadByUser: {},
  threads: [
    {
      id: 'team-all', type: 'team', name: 'All staff', memberIds: ['u1','u2','u3','u4'],
      messages: [
        { id: 'm1', authorId: 'u1', text: 'Morning team — please check today’s roster before heading out.', createdAt: `${seedToday}T07:15:00` },
        { id: 'm2', authorId: 'u2', text: 'All set for Southbank.', createdAt: `${seedToday}T07:30:00` }
      ]
    },
    {
      id: 'dm-u1-u2', type: 'dm', name: 'Mary Johnson', memberIds: ['u1','u2'],
      messages: [
        { id: 'm3', authorId: 'u1', text: 'Mary, can you cover Greenline Offices on Monday?', createdAt: `${seedToday}T12:14:00` },
        { id: 'm4', authorId: 'u2', text: 'Yes, I can cover it.', createdAt: `${seedToday}T13:14:00` }
      ]
    }
  ]
};

function buildPreviewState() {
  const preview = (URL_PARAMS.get('preview') || '').toLowerCase();
  if (!preview) return structuredClone(seed);
  const role = URL_PARAMS.get('user') === 'admin' ? 'admin' : 'employee';
  const base = structuredClone(seed);
  const user = base.users.find(u => u.role === role) || base.users[0];
  base.currentUserId = user.id;
  base.loginRole = user.role;
  base.activeTab = URL_PARAMS.get('tab') || (role === 'admin' ? 'roster' : 'clock');
  const previewDate = URL_PARAMS.get('date') || todayISO();
  base.rosterDate = previewDate;
  base.rosterWeekAnchor = previewDate;
  base.previewStaffOpen = false;
  base.previewClientOpen = false;
  base.previewThemeOpen = false;
  base.showMoreMenu = false;
  base.showChatStarter = false;
  base.showAttachmentSheet = false;
  base.mobileThreadOpen = false;
  base.modal = null;
  if (base.activeTab === 'clock' && user.role === 'employee' && URL_PARAMS.get('clock') === 'active') {
    const personalShifts = base.shifts.filter(s => s.employeeIds.includes(user.id));
    const shift = personalShifts.find(s => s.date === base.rosterDate) || personalShifts[0] || null;
    if (shift) {
      base.clockRecords = base.clockRecords.filter(r => !(r.userId === user.id && !r.clockOut));
      const startedAt = new Date(Date.now() - 67 * 60000).toISOString();
      base.clockRecords.unshift({ id: 'preview-clock-live', userId: user.id, shiftId: shift.id, clientId: shift.clientId, date: shift.date, clockIn: startedAt, clockOut: null, location: shift.location, source: 'preview-live' });
    }
  }
  const previewModal = (URL_PARAMS.get('modal') || '').toLowerCase();
  if ((URL_PARAMS.get('theme') || '').toLowerCase() === 'open') base.previewThemeOpen = true;
  if (previewModal) {
    const previewShift = base.shifts.find(s => s.date === base.rosterDate) || base.shifts[0] || null;
    if (previewModal === 'shift-details' && previewShift) base.modal = { type: 'shift-details', data: { shift: previewShift } };
    if (previewModal === 'shift-edit' && previewShift) base.modal = { type: 'shift', data: { shift: previewShift } };
    if (previewModal === 'shift-add') base.modal = { type: 'shift', data: {} };
    if (previewModal === 'admin-timesheet') {
      const previewEmployee = base.users.find(u => u.role === 'employee') || user;
      const previewRecord = base.clockRecords.find(r => r.userId === previewEmployee.id && r.clockOut) || base.clockRecords.find(r => r.clockOut) || null;
      const previewEntry = previewRecord ? {
        userId: previewEmployee.id,
        date: previewRecord.date,
        relatedShiftId: previewRecord.shiftId || '',
        relatedName: (previewRecord.shiftId ? (base.clients.find(c => c.id === (base.shifts.find(s => s.id === previewRecord.shiftId) || {}).clientId)?.name || 'Shift') : (previewRecord.clientName || 'Shift')),
        location: previewRecord.location || '',
        start: previewRecord.clockIn.split('T')[1].slice(0,5),
        end: previewRecord.clockOut.split('T')[1].slice(0,5),
        notes: previewRecord.notes || '',
        statusLabel: 'Approved entry'
      } : {
        userId: previewEmployee.id,
        date: base.rosterDate,
        relatedShiftId: previewShift?.id || '',
        relatedName: previewShift ? (base.clients.find(c => c.id === previewShift.clientId)?.name || 'Shift') : 'Shift',
        location: previewShift?.location || '',
        start: previewShift?.start || '09:00',
        end: previewShift?.end || '13:00',
        notes: '',
        statusLabel: 'Approved entry'
      };
      base.modal = { type: 'admin-timesheet-edit', data: { entryType: 'approved', entryId: previewRecord?.id || 'preview-entry', prefill: previewEntry } };
    }
  }
  return base;
}

function loadState() {
  try {
    const raw = STORAGE.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(seed);
    const loaded = Object.assign(structuredClone(seed), JSON.parse(raw));
    loaded.rosterDate = todayISO();
    loaded.rosterWeekAnchor = todayISO();
    loaded.reviewWeekAnchor = loaded.reviewWeekAnchor || loaded.rosterWeekAnchor || todayISO();
    loaded.clockView = loaded.clockView || 'main';
    loaded.clockSubmissionDraft = loaded.clockSubmissionDraft || null;
    loaded.showClockSubmissionDetails = !!loaded.showClockSubmissionDetails;
    loaded.showAdminAlertTray = false;
    loaded.notificationsEnabled = loaded.notificationsEnabled !== false;
    loaded.notificationsPrompted = !!loaded.notificationsPrompted;
    loaded.adminTimesheetUserId = loaded.adminTimesheetUserId || '';
    loaded.adminTimesheetSearch = loaded.adminTimesheetSearch || '';
    loaded.sharedUpdatedAt = loaded.sharedUpdatedAt || '';
    loaded.previewStaffOpen = false;
    loaded.previewClientOpen = false;
    loaded.previewThemeOpen = false;
    return loaded;
  } catch {
    return structuredClone(seed);
  }
}
let state = PREVIEW_MODE ? buildPreviewState() : loadState();

function serializeStateForSync(source = state) {
  return REMOTE_SYNC_KEYS.reduce((acc, key) => {
    acc[key] = structuredClone(source[key]);
    return acc;
  }, {});
}

function applyRemoteSyncedState(remote, options = {}) {
  if (!remote || typeof remote !== 'object') return false;
  remoteSyncHydrating = true;
  try {
    REMOTE_SYNC_KEYS.forEach(key => {
      if (key in remote) state[key] = structuredClone(remote[key]);
    });
    if (!state.adminTimesheetUserId) state.adminTimesheetUserId = state.users.find(user => user.role === 'employee')?.id || '';
    STORAGE.setItem(STORAGE_KEY, JSON.stringify(state));
  } finally {
    remoteSyncHydrating = false;
  }
  if (options.render !== false) render();
  return true;
}

async function pullRemoteState(options = {}) {
  if (!REMOTE_SYNC_ENABLED || remoteSyncInflight) return null;
  remoteSyncInflight = true;
  try {
    const response = await fetch(REMOTE_SYNC_ENDPOINT, { headers: { 'accept': 'application/json' } });
    if (!response.ok) return null;
    const payload = await response.json();
    const remote = payload?.state;
    if (!remote || typeof remote !== 'object') return null;
    const remoteStamp = new Date(remote.sharedUpdatedAt || 0).getTime();
    const localStamp = new Date(state.sharedUpdatedAt || 0).getTime();
    if (!remoteSyncBootstrapped || remoteStamp > localStamp) {
      applyRemoteSyncedState(remote, { render: options.render !== false });
    }
    remoteSyncBootstrapped = true;
    return remote;
  } catch (error) {
    return null;
  } finally {
    remoteSyncInflight = false;
  }
}

async function pushRemoteState() {
  if (!REMOTE_SYNC_ENABLED || remoteSyncHydrating) return;
  const payload = serializeStateForSync(state);
  payload.sharedUpdatedAt = new Date().toISOString();
  state.sharedUpdatedAt = payload.sharedUpdatedAt;
  STORAGE.setItem(STORAGE_KEY, JSON.stringify(state));
  try {
    await fetch(REMOTE_SYNC_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: JSON.stringify({ state: payload })
    });
    remoteSyncBootstrapped = true;
  } catch (error) {
    // silent fallback to local state
  }
}

function scheduleRemotePush() {
  if (!REMOTE_SYNC_ENABLED || remoteSyncHydrating) return;
  clearTimeout(remoteSyncPushTimer);
  remoteSyncPushTimer = setTimeout(() => { pushRemoteState(); }, 700);
}

function saveState() {
  if (PREVIEW_MODE) return;
  STORAGE.setItem(STORAGE_KEY, JSON.stringify(state));
  if (!remoteSyncHydrating) scheduleRemotePush();
}
function resetState() { state = structuredClone(seed); saveState(); render(); }
function currentUser() { return state.users.find(u => u.id === state.currentUserId) || null; }
function isDesktopAdminRosterView() { const user = currentUser(); return !!(user && user.role === 'admin' && state.activeTab === 'roster' && !isMobile()); }
function userById(id) { return state.users.find(u => u.id === id); }
function clientById(id) { return state.clients.find(c => c.id === id); }
function shiftById(id) { return state.shifts.find(s => s.id === id); }
function clientNameForShift(shift) { return clientById(shift.clientId)?.name || shift.relatedName || 'Shift'; }
function activeClock(userId) { return state.clockRecords.find(r => r.userId === userId && !r.clockOut) || null; }
function pendingClockApprovalsForUser(userId) { return (state.clockApprovals || []).filter(r => r.userId === userId); }
function pendingClockMinutes(record) { return record.clockIn && record.clockOut ? Math.max(0, Math.round((new Date(record.clockOut) - new Date(record.clockIn)) / 60000)) : 0; }
function shiftsForUser(userId) { return state.shifts.filter(s => s.employeeIds.includes(userId)).sort((a,b)=>`${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`)); }
function shiftsForDate(date) { return state.shifts.filter(s => s.date === date).sort((a,b)=>a.start.localeCompare(b.start)); }
function rosterWeekBase() {
  return state.rosterWeekAnchor || state.rosterDate || todayISO();
}
function weekDates(base = rosterWeekBase()) {
  const start = startOfWeek(base);
  return Array.from({length:7}, (_,i)=>addDays(start,i));
}
function reorderDatesFrom(base, dates) {
  const idx = dates.indexOf(base);
  if (idx === -1) return dates;
  return dates.slice(idx).concat(dates.slice(0, idx));
}
function inCurrentWeek(date) {
  const start = startOfWeek(rosterWeekBase());
  const end = endOfWeek(rosterWeekBase());
  return date >= start && date <= end;
}
function recordMinutes(r) {
  if (!r.clockOut) return 0;
  const start = new Date(r.clockIn), end = new Date(r.clockOut);
  return Math.max(0, Math.round((end - start)/60000));
}
function employeeWeeklySummary(userId) {
  const approved = state.clockRecords.filter(r => r.userId === userId && r.clockOut && inCurrentWeek(r.date));
  const pendingManual = state.manualRequests.filter(r => r.userId === userId && r.status === 'pending' && inCurrentWeek(r.date));
  const pendingClock = pendingClockApprovalsForUser(userId).filter(r => r.status === 'pending' && inCurrentWeek(r.date));
  const declinedClock = pendingClockApprovalsForUser(userId).filter(r => r.status === 'declined' && inCurrentWeek(r.date));
  const approvedMinutes = approved.reduce((s,r)=>s+recordMinutes(r),0);
  const pendingManualMinutes = pendingManual.reduce((s,r)=>s+minsBetween(r.start,r.end),0);
  const pendingClockMinutesTotal = pendingClock.reduce((s,r)=>s+pendingClockMinutes(r),0);
  const pendingMinutes = pendingManualMinutes + pendingClockMinutesTotal;
  return {
    approved,
    pendingManual,
    pendingClock,
    declinedClock,
    approvedMinutes,
    pendingMinutes,
    approvedPay: approvedMinutes / 60 * HOURLY_RATE,
    pendingPay: pendingMinutes / 60 * HOURLY_RATE
  };
}

function adminTimesheetEntriesForUser(userId, base = rosterWeekBase()) {
  const workDays = weekDates(base).slice(0, 5);
  return workDays.map(date => {
    const approvedEntries = state.clockRecords
      .filter(r => r.userId === userId && r.clockOut && r.date === date)
      .map(r => {
        const shift = r.shiftId ? shiftById(r.shiftId) : null;
        const locationShort = ((r.location || shift?.location || '').split(',')[0] || 'Melbourne').trim();
        return {
          id: r.id,
          entryType: 'approved',
          date,
          shiftId: r.shiftId || null,
          clientId: r.clientId || shift?.clientId || null,
          jobName: shift ? clientNameForShift(shift) : (r.clientName || clientById(r.clientId)?.name || 'Shift'),
          locationShort,
          start: timeSlice(r.clockIn),
          end: timeSlice(r.clockOut),
          minutes: recordMinutes(r),
          statusLabel: 'Approved',
          statusClass: 'approved',
          notes: r.notes || ''
        };
      });
    const pendingClockEntries = (state.clockApprovals || [])
      .filter(r => r.userId === userId && r.status === 'pending' && r.date === date)
      .map(r => {
        const shift = r.shiftId ? shiftById(r.shiftId) : null;
        const locationShort = ((r.location || shift?.location || '').split(',')[0] || 'Melbourne').trim();
        return {
          id: r.id,
          entryType: 'pending-clock',
          date,
          shiftId: r.shiftId || null,
          clientId: r.clientId || shift?.clientId || null,
          jobName: r.clientName || (shift ? clientNameForShift(shift) : clientById(r.clientId)?.name) || 'Clock entry',
          locationShort,
          start: timeSlice(r.clockIn),
          end: timeSlice(r.clockOut),
          minutes: pendingClockMinutes(r),
          statusLabel: 'Pending approval',
          statusClass: 'pending',
          notes: r.notes || ''
        };
      });
    const pendingManualEntries = state.manualRequests
      .filter(r => r.userId === userId && r.status === 'pending' && r.date === date)
      .map(r => {
        const shift = r.relatedShiftId ? shiftById(r.relatedShiftId) : null;
        const locationShort = ((r.location || shift?.location || '').split(',')[0] || 'Melbourne').trim();
        return {
          id: r.id,
          entryType: 'pending-manual',
          date,
          shiftId: r.relatedShiftId || null,
          clientId: shift?.clientId || null,
          jobName: r.relatedName || (shift ? clientNameForShift(shift) : 'Manual entry'),
          locationShort,
          start: r.start,
          end: r.end,
          minutes: minsBetween(r.start, r.end),
          statusLabel: 'Correction sent',
          statusClass: 'manual',
          notes: r.notes || ''
        };
      });
    const entries = [...approvedEntries, ...pendingClockEntries, ...pendingManualEntries].sort((a, b) => `${a.start}`.localeCompare(`${b.start}`));
    const dayName = new Date(`${date}T12:00:00`).toLocaleDateString('en-AU', { weekday: 'short' });
    return { date, dayName, entries };
  });
}

function adminTimesheetRows(base = rosterWeekBase()) {
  return state.users.filter(u => u.role === 'employee').map(person => {
    const summary = employeeWeeklySummary(person.id);
    const days = adminTimesheetEntriesForUser(person.id, base);
    const weekEntryCount = days.reduce((sum, day) => sum + day.entries.length, 0);
    const weekdayMinutes = days.flatMap(day => day.entries).reduce((sum, entry) => sum + entry.minutes, 0);
    return { person, days, weekEntryCount, weekdayMinutes, ...summary };
  });
}

function adminTimesheetEmployees() {
  return state.users.filter(u => u.role === 'employee');
}

function adminTimesheetSelectedUserId() {
  const employees = adminTimesheetEmployees();
  if (!employees.length) return '';
  if (employees.some(person => person.id === state.adminTimesheetUserId)) return state.adminTimesheetUserId;
  state.adminTimesheetUserId = employees[0].id;
  return state.adminTimesheetUserId;
}

function adminTimesheetRowForUser(userId, base = rosterWeekBase()) {
  const person = state.users.find(u => u.id === userId && u.role === 'employee');
  if (!person) return null;
  const summary = employeeWeeklySummary(person.id);
  const days = adminTimesheetEntriesForUser(person.id, base);
  const weekEntryCount = days.reduce((sum, day) => sum + day.entries.length, 0);
  const weekdayMinutes = days.flatMap(day => day.entries).reduce((sum, entry) => sum + entry.minutes, 0);
  return { person, days, weekEntryCount, weekdayMinutes, ...summary };
}

function adminTimesheetSearchMatches() {
  const q = String(state.adminTimesheetSearch || '').trim().toLowerCase();
  if (!q) return [];
  return adminTimesheetEmployees()
    .filter(person => (`${person.name} ${person.title || ''}`).toLowerCase().includes(q))
    .slice(0, 6);
}

function renderAdminTimesheetSingleRow(row) {
  if (!row) return '<div class="empty">No employee selected.</div>';
  const employees = adminTimesheetEmployees();
  const currentIndex = Math.max(0, employees.findIndex(person => person.id === row.person.id));
  const results = adminTimesheetSearchMatches();
  return `
    <section class="v239-admin-timesheet-spotlight">
      <div class="v239-admin-timesheet-toolbar">
        <button class="v239-admin-employee-nav" data-action="move-admin-timesheet-user" data-offset="-1" aria-label="Previous employee">‹</button>
        <div class="v239-admin-timesheet-selected-card">
          <div class="v239-admin-timesheet-selected-top">
            <span class="v239-admin-timesheet-chip">Employee timesheet</span>
            <small>${currentIndex + 1} of ${employees.length}</small>
          </div>
          <h4>${esc(row.person.name)}</h4>
          <p>${esc(row.person.title || 'Employee')} · ${row.weekEntryCount} ${row.weekEntryCount === 1 ? 'shift' : 'shifts'} this work week</p>
          <div class="v239-admin-timesheet-stats">
            <span><strong>${fmtDuration(row.approvedMinutes)}</strong><small>Approved</small></span>
            <span><strong>${fmtDuration(row.pendingMinutes)}</strong><small>Pending</small></span>
          </div>
        </div>
        <button class="v239-admin-employee-nav" data-action="move-admin-timesheet-user" data-offset="1" aria-label="Next employee">›</button>
      </div>
      <div class="v239-admin-timesheet-search-wrap">
        <form id="admin-timesheet-search-form" class="v239-admin-timesheet-search-form">
          <label class="v239-admin-timesheet-search">
            <span>${icon('search')}</span>
            <input id="admin-timesheet-user-search" name="adminTimesheetUserSearch" type="search" placeholder="Search employee name" value="${esc(state.adminTimesheetSearch || '')}" autocomplete="off" spellcheck="false">
          </label>
          <button type="submit" class="v239-admin-timesheet-search-btn">Search</button>
        </form>
        ${results.length ? `<div class="v239-admin-timesheet-search-results">${results.map(person => `<button class="v239-admin-search-result" data-action="select-admin-timesheet-user" data-user-id="${person.id}"><strong>${esc(person.name)}</strong><small>${esc(person.title || 'Employee')}</small></button>`).join('')}</div>` : state.adminTimesheetSearch ? `<div class="v239-admin-timesheet-no-results">No employee match found. Try another name.</div>` : ''}
      </div>
      <div class="v239-admin-timesheet-days-stack">
        ${row.days.map(day => `<section class="v239-admin-day-card ${day.entries.length ? '' : 'empty'}"><div class="v239-admin-day-card-head"><div><strong>${esc(day.dayName)} ${fmtDate(day.date)}</strong><small>${day.entries.length} ${day.entries.length === 1 ? 'entry' : 'entries'}</small></div></div>${day.entries.length ? `<div class="v239-admin-entry-stack">${day.entries.map(entry => `<button type="button" class="v239-admin-entry-card ${entry.statusClass}" data-action="open-admin-timesheet-entry" data-entry-type="${entry.entryType}" data-entry-id="${entry.id}"><div class="v239-admin-entry-card-main"><strong>${esc(entry.jobName)}</strong><span>${esc(entry.locationShort)}</span></div><div class="v239-admin-entry-card-side"><span>${fmtTime(entry.start)} – ${fmtTime(entry.end)}</span><small>${fmtDuration(entry.minutes)} · ${esc(entry.statusLabel)}</small></div></button>`).join('')}</div>` : `<div class="v239-admin-day-card-empty">No shifts logged.</div>`}</section>`).join('')}
      </div>
    </section>
  `;
}

function initials(name='') { return name.split(/\s+/).filter(Boolean).slice(0,2).map(s=>s[0]).join('').toUpperCase() || 'ER'; }
function setMessage(text='') { state.uiMessage = text; saveState(); render(); if (text) setTimeout(()=>{ if (state.uiMessage===text){ state.uiMessage=''; saveState(); render(); } }, 2400); }
function openModal(type, data={}) { state.modal = { type, data }; saveState(); render(); }
function closeModal() {
  document.documentElement.classList.remove('v196-modal-panel-open');
  document.body.classList.remove('v196-modal-panel-open');
  const returnTo = state.modal?.data?.returnTo || null;
  state.modal = returnTo ? structuredClone(returnTo) : null;
  saveState();
  render();
}
function captureShiftDraftFromForm() {
  const form = document.getElementById('shift-form');
  if (!(form instanceof HTMLFormElement)) return null;
  const fd = new FormData(form);
  const clientId = String(fd.get('clientId') || '').trim();
  const fallbackClientName = (document.getElementById('client-search-combo')?.value || '').trim();
  return {
    id: form.dataset.shiftId || '',
    clientId,
    customClient: String(fd.get('customClient') || (!clientId ? fallbackClientName : '') || '').trim(),
    date: String(fd.get('date') || state.rosterDate || todayISO()).trim(),
    start: String(fd.get('start') || '09:00').trim(),
    end: String(fd.get('end') || '13:00').trim(),
    location: String(fd.get('location') || '').trim(),
    notes: String(fd.get('notes') || '').trim(),
    employeeIds: fd.getAll('employeeIds').map(String),
    theme: String(fd.get('theme') || 'sage').trim(),
    status: String(fd.get('status') || 'Published').trim()
  };
}
function isMobile() { return window.matchMedia('(max-width: 1023px)').matches; }

const SHIFT_THEME_OPTIONS = [
  { key:'sage', label:'Leaf green', accent:'#6f8947', soft:'#e7efdb' },
  { key:'sand', label:'Olive gold', accent:'#86a91c', soft:'#eff4d7' },
  { key:'forest', label:'Amber gold', accent:'#d79f23', soft:'#fbefcf' },
  { key:'mauve', label:'Rose mauve', accent:'#b23687', soft:'#f6e0f0' },
  { key:'gumleaf', label:'Ocean blue', accent:'#2a84e3', soft:'#e2efff' },
  { key:'charcoal', label:'Deep olive', accent:'#7f944d', soft:'#edf2df' },
  { key:'terracotta', label:'Terracotta', accent:'#ba5c56', soft:'#f3ddda' },
  { key:'brick', label:'Brick red', accent:'#a64a43', soft:'#efd8d3' },
  { key:'copper', label:'Copper', accent:'#b06b50', soft:'#f4dfd5' },
  { key:'peach', label:'Soft peach', accent:'#cf9269', soft:'#f8e7dc' },
  { key:'blush', label:'Blush pink', accent:'#d89a98', soft:'#f7e7e7' },
  { key:'coral', label:'Coral', accent:'#c65a58', soft:'#f5dedd' },
  { key:'apricot', label:'Apricot', accent:'#dfaf63', soft:'#faecd2' },
  { key:'oak', label:'Oak', accent:'#b28e56', soft:'#f2e8d3' },
  { key:'mustard', label:'Mustard', accent:'#c1a04b', soft:'#f7edcf' },
  { key:'sun', label:'Sun gold', accent:'#d4af45', soft:'#faefcc' },
  { key:'citrus', label:'Citrus', accent:'#d5b565', soft:'#fbefd8' },
  { key:'olive', label:'Olive', accent:'#8f8851', soft:'#ece8d7' },
  { key:'moss', label:'Moss', accent:'#98a152', soft:'#edf0da' },
  { key:'fern', label:'Fern', accent:'#8da24b', soft:'#e9efda' },
  { key:'eucalyptus', label:'Eucalyptus', accent:'#9cad71', soft:'#eef2e1' },
  { key:'celery', label:'Celery', accent:'#a8b78d', soft:'#f1f4e8' },
  { key:'pine', label:'Pine', accent:'#4e7558', soft:'#dfe9e0' },
  { key:'spruce', label:'Spruce', accent:'#55745c', soft:'#e1e9e2' },
  { key:'hunter', label:'Hunter', accent:'#4f6f4c', soft:'#dde7dc' },
  { key:'jade', label:'Jade', accent:'#4a8b72', soft:'#dcefe7' },
  { key:'sageblue', label:'Sage blue', accent:'#809a9d', soft:'#e6eeef' },
  { key:'teal', label:'Teal', accent:'#426f7d', soft:'#dbe7ec' },
  { key:'steel', label:'Steel blue', accent:'#4e8097', soft:'#ddebf1' },
  { key:'sky', label:'Sky blue', accent:'#6f9fbe', soft:'#e7f0f7' },
  { key:'royal', label:'Royal blue', accent:'#436cbd', soft:'#dce6f8' },
  { key:'indigo', label:'Indigo', accent:'#335a95', soft:'#d7e1f2' },
  { key:'navy', label:'Navy', accent:'#2f4f7e', soft:'#d5e0ee' },
  { key:'denim', label:'Denim', accent:'#5978a5', soft:'#e1e8f1' },
  { key:'violet', label:'Violet', accent:'#6f5ab5', soft:'#e7e1f7' },
  { key:'lavender', label:'Lavender', accent:'#8f7dc7', soft:'#efeafb' },
  { key:'plum', label:'Plum', accent:'#7a4a7a', soft:'#eaddec' },
  { key:'berry', label:'Berry', accent:'#8c4a66', soft:'#efdee6' },
  { key:'mulberry', label:'Mulberry', accent:'#934d82', soft:'#f0dff0' },
  { key:'wine', label:'Wine', accent:'#7a475e', soft:'#e9dce2' },
  { key:'dusty', label:'Dusty mauve', accent:'#8d657e', soft:'#ede4ea' },
  { key:'graphite', label:'Graphite', accent:'#49515a', soft:'#dde0e4' },
  { key:'slate', label:'Slate', accent:'#596270', soft:'#e3e6eb' },
  { key:'stone', label:'Stone', accent:'#77766d', soft:'#eceae4' },
  { key:'smoke', label:'Smoke', accent:'#6a6f78', soft:'#e6e8ec' }
];
const themes = Object.fromEntries(SHIFT_THEME_OPTIONS.map(option => [option.key, [option.soft, option.accent]]));
function shiftThemeOption(key) { return SHIFT_THEME_OPTIONS.find(option => option.key === key) || SHIFT_THEME_OPTIONS[0]; }
function shiftTheme(shift) { const option = shiftThemeOption(shift.theme); return [option.soft, option.accent]; }
function icon(name) {
  const icons = {
    home: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    roster: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 3v4M16 3v4M4 10h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    calendar: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3v4M16 3v4M4 10h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    inbox: '<svg viewBox="0 0 24 24"><path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m5 8 7 6 7-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 8v5l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m16 16 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="18" cy="12" r="1.8" fill="currentColor"/></svg>',
    clients: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="14" y="4" width="6" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="4" y="14" width="6" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="14" y="14" width="6" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    team: '<svg viewBox="0 0 24 24"><path d="M6 18c0-2 2.2-3.6 5-3.6s5 1.6 5 3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="9" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    docs: '<svg viewBox="0 0 24 24"><path d="M7 4h7l5 5v11a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M14 4v5h5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    alerts: '<svg viewBox="0 0 24 24"><path d="M12 4a4 4 0 0 1 4 4v2.8c0 1 .4 2 1.1 2.8L18.5 15v1H5.5v-1l1.4-1.4c.7-.8 1.1-1.8 1.1-2.8V8a4 4 0 0 1 4-4z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 19a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    account: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 19c0-3 3-5 7-5s7 2 7 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    logout: '<svg viewBox="0 0 24 24"><path d="M10 7V5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 12H4m0 0 3-3m-3 3 3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    directions: '<svg viewBox="0 0 24 24"><path d="M5 19 19 5m0 0-6 1m6-1-1 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };
  return icons[name] || icons.more;
}

function login(identifier, password) {
  const safeIdentifier = String(identifier || '').trim();
  const safePassword = String(password || '').trim();
  const user = state.users.find(u => userMatchesIdentifier(u, safeIdentifier) && u.password === safePassword && u.status !== 'archived');
  if (!user) return false;
  state.currentUserId = user.id;
  state.loginRole = user.role;
  state.activeTab = 'home';
  state.clockView = 'main';
  state.rosterDate = todayISO();
  state.rosterWeekAnchor = todayISO();
  state.reviewWeekAnchor = todayISO();
  state.showMoreMenu = false;
  state.showAdminAlertTray = false;
  state.showChatStarter = false;
  state.showAttachmentSheet = false;
  state.composerAttachments = [];
  state.showAdminAlertTray = false;
  state.clockSubmissionDraft = null;
  state.showClockSubmissionDetails = false;
  state.mobileThreadOpen = false;
  state.selectedThreadId = user.role === 'admin' ? 'team-all' : 'dm-u1-u2';
  saveState();
  requestNotificationAccess();
  if (user.role === 'admin') {
    const latestUnread = unreadAlertsForUser(user)[0];
    if (latestUnread) showSystemNotification(latestUnread.previewTitle || 'EarthRoster admin alert', latestUnread.previewBody || latestUnread.text || '', latestUnread.id);
  }
  return true;
}
function logout() { state.currentUserId = null; state.activeTab = 'home'; state.clockView = 'main'; state.clockSubmissionDraft = null; state.showClockSubmissionDetails = false; state.showAdminAlertTray = false; state.showMoreMenu = false; state.showChatStarter = false; state.showAttachmentSheet = false; state.composerAttachments = []; state.modal = null; saveState(); render(); }

function navForUser(user) {
  return [
    { key: 'home', label: 'Home', icon: 'home', color: 'var(--earth-green)' },
    { key: 'roster', label: 'Roster', icon: 'roster', color: 'var(--earth-sky)' },
    { key: 'inbox', label: 'Chat', icon: 'inbox', color: 'var(--earth-violet)' },
    { key: 'clock', label: 'Clock', icon: 'clock', color: 'var(--earth-amber)' }
  ];
}
function moreItems(user) {
  const adminOnly = [
    { key: 'clients', label: 'Clients', icon: 'clients', color: 'var(--earth-green)' },
    { key: 'team', label: 'Team', icon: 'team', color: 'var(--earth-sky)' }
  ];
  const shared = [
    { key: 'docs', label: 'Documents', icon: 'docs', color: 'var(--earth-brown)' },
    { key: 'alerts', label: 'Alerts', icon: 'alerts', color: 'var(--earth-clay)' },
    { key: 'account', label: 'Account', icon: 'account', color: 'var(--earth-olive)' },
    { key: 'logout', label: 'Log out', icon: 'logout', color: 'var(--earth-clay)' }
  ];
  return user.role === 'admin' ? [...adminOnly, ...shared] : shared;
}
function canAccessTab(user, tab) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return !['clients', 'team'].includes(tab);
}


function renderLogin() {
  return `
    <div class="login-screen v232-login-screen">
      <div class="v232-login-shell">
        <section class="v232-login-card-wrap">
          <div class="v232-login-card">
            <div class="v232-login-top">
              <img src="icon-512.png" alt="WestWonders&Co logo" class="v232-login-logo" />
              <div class="v232-login-copy">
                <div class="eyebrow">WESTWONDERS&CO</div>
                <h1>Welcome back</h1>
                <p>Sign in to manage rosters, shifts, messages and timesheets.</p>
              </div>
            </div>

            <form id="login-form" class="v232-login-form">
              <label>
                <span>Email or phone number</span>
                <input id="login-identifier" type="text" placeholder="you@company.com or 04xx xxx xxx" required autocapitalize="none" spellcheck="false" autocomplete="username">
              </label>
              <label>
                <span>Password</span>
                <input id="login-password" type="password" placeholder="Enter password" required autocomplete="current-password">
              </label>
              <button type="submit" class="btn btn-primary v232-login-submit">Sign in</button>
            </form>
          </div>
        </section>
      </div>
    </div>
  `;
}

function topShell(user, content) {
  const shellClasses = [
    'app-shell',
    user.role === 'admin' ? 'role-admin' : 'role-employee',
    `tab-${state.activeTab}`,
    state.showMoreMenu ? 'menu-open' : '',
    (state.activeTab === 'inbox' && state.mobileThreadOpen) ? 'thread-open' : '',
    state.modal ? 'modal-open' : '',
    (!isMobile() && user.role === 'admin' && state.activeTab === 'roster') ? 'desktop-roster-focus' : ''
  ].filter(Boolean).join(' ');
  return `
    <div class="${shellClasses}">
      ${renderDesktopSidebar(user)}
      <div class="main-shell">
        ${renderTopbar(user)}
        <main class="main-content">${content}</main>
        ${renderMobileNav(user)}
      </div>
      ${renderMoreMenu(user)}
      ${renderModal(user)}
    </div>
  `;
}

function renderTopbar(user) {
  if (state.activeTab === 'home') return '';
  if (state.activeTab === 'roster' && (isMobile() || (!isMobile() && user.role === 'admin'))) return '';
  const unreadCount = unreadAlertsForUser(user).length;
  const trayItems = user.role === 'admin' ? adminNotificationItems(user, 4) : [];
  return `
    <header class="topbar">
      <div>
        <div class="eyebrow">${user.role === 'admin' ? 'Admin hub' : 'Employee hub'}</div>
        <h2>${tabTitle()}</h2>
      </div>
      <div class="topbar-user v236-topbar-user">
        ${user.role === 'admin' ? `<div class="v236-topbar-alerts ${state.showAdminAlertTray ? 'open' : ''}">
          <button type="button" class="v236-topbar-alert-btn ${unreadCount ? 'has-unread' : ''}" data-action="toggle-admin-alert-tray" aria-label="Open notifications">
            <span class="v236-topbar-alert-icon">${icon('alerts')}</span>
            ${unreadCount ? `<em class="v234-nav-badge desktop">${esc(unreadCount > 99 ? '99+' : String(unreadCount))}</em>` : ''}
          </button>
          ${state.showAdminAlertTray ? `<div class="v236-topbar-alert-tray">
            <div class="v236-topbar-alert-tray-head"><strong>Notification preview</strong><span>${unreadCount ? `${unreadCount} unread` : 'All caught up'}</span></div>
            <div class="v236-topbar-alert-tray-list">
              ${trayItems.map(item => `<button type="button" class="v236-topbar-alert-row ${isAlertReadByUser(user.id, item.id) ? 'is-read' : 'is-unread'}" data-action="open-admin-alert-preview" data-alert-id="${item.id}">
                <div class="v236-topbar-alert-row-icon">${icon(item.kind === 'clock-approval' ? 'clock' : 'alerts')}</div>
                <div class="v236-topbar-alert-row-copy"><strong>${esc(item.previewTitle || (item.kind === 'clock-approval' ? 'Clock approval waiting' : 'Alert'))}</strong><span>${esc(item.previewBody || item.text || '')}</span><small>${fmtDateTime(item.createdAt)}</small></div>
              </button>`).join('') || '<div class="empty">No notifications right now.</div>'}
            </div>
          </div>` : ''}
        </div>` : ''}
        <span class="avatar mini">${initials(user.name)}</span>
      </div>
    </header>
  `;
}

function navUnreadBadge(count, extraClass = '') {
  if (!count) return '';
  const safeCount = count > 99 ? '99+' : String(count);
  return `<em class="v234-nav-badge ${extraClass}">${esc(safeCount)}</em>`;
}

function renderDesktopSidebar(user) {
  const base = navForUser(user);
  const desktopItems = [...base, ...moreItems(user).filter(item => item.key !== 'logout'), { key: 'logout', label: 'Log out', icon: 'logout', color: 'var(--earth-clay)' }];
  const unreadAlertCount = unreadAlertsForUser(user).length;
  return `
    <aside class="sidebar-desktop">
      <div class="brand-card">
        <img src="icon-192.png" alt="EarthRoster" />
        <div>
          <strong>EarthRoster</strong>
          <small>${user.role === 'admin' ? 'Admin workspace' : 'Employee workspace'}</small>
        </div>
      </div>
      <div class="side-profile">
        <div class="avatar">${initials(user.name)}</div>
        <div><strong>${esc(user.name)}</strong><small>${esc(user.title)}</small></div>
      </div>
      <nav class="sidebar-nav">
        ${desktopItems.map(item => {
          const badge = item.key === 'alerts' ? navUnreadBadge(unreadAlertCount, 'desktop') : '';
          if (item.key === 'logout') {
            return `
          <button class="side-btn logout-btn" data-action="logout"><span class="side-icon" style="color:${item.color}">${icon(item.icon)}</span><span>${item.label}</span>${badge}</button>`;
          }
          return `
          <button class="side-btn ${state.activeTab === item.key ? 'active' : ''}" data-action="set-tab" data-tab="${item.key}"><span class="side-icon" style="color:${item.color}">${icon(item.icon)}</span><span>${item.label}</span>${badge}</button>`;
        }).join('')}
      </nav>
    </aside>
  `;
}

function renderMobileNav(user) {
  if (isMobile() && (state.showMoreMenu || (state.activeTab === 'inbox' && state.mobileThreadOpen))) return '';
  const unreadAlertCount = unreadAlertsForUser(user).length;
  const items = [...navForUser(user), { key: 'more', label: 'More', icon: 'more', color: 'var(--earth-olive)' }];
  return `
    <nav class="mobile-nav">
      ${items.map(item => {
        const badge = item.key === 'more' ? navUnreadBadge(unreadAlertCount, 'mobile-more') : '';
        return `
        <button class="mobile-nav-btn ${item.key !== 'more' && state.activeTab === item.key ? 'active' : ''}" data-action="${item.key === 'more' ? 'open-more' : 'set-tab'}" ${item.key === 'more' ? '' : `data-tab="${item.key}"`}>
          <span class="mobile-nav-icon" style="color:${item.color}"><span class="mobile-nav-glyph">${icon(item.icon)}</span>${badge}</span>
          <span>${item.label}</span>
        </button>`;
      }).join('')}
    </nav>
  `;
}
function renderMoreMenu(user) {
  const items = moreItems(user);
  const mobileClass = items.length > 4 ? 'three-up' : 'two-up';
  const unreadAlertCount = unreadAlertsForUser(user).length;
  return `
    <div class="more-overlay ${state.showMoreMenu ? 'show' : ''}" id="more-overlay" ${state.showMoreMenu ? '' : 'hidden'}>
      <div class="more-sheet compact-more-sheet footer-menu-sheet ${mobileClass}">
        <div class="sheet-handle" aria-hidden="true"></div>
        <div class="more-sheet-topline">
          <div><div class="eyebrow">More</div><h3>Menu</h3></div>
          <button type="button" class="btn btn-secondary more-close" data-action="close-more">Close</button>
        </div>
        <div class="more-grid compact-more-grid ${mobileClass}">
          ${items.map(item => {
            const badge = item.key === 'alerts' ? navUnreadBadge(unreadAlertCount, 'more-menu') : '';
            if (item.key === 'logout') {
              return `
            <button class="more-card compact-more-card" data-action="logout">
              <span class="more-icon" style="color:${item.color}"><span class="more-glyph">${icon(item.icon)}</span></span>
              <span>${item.label}</span>
              ${badge}
            </button>`;
            }
            return `
            <button class="more-card compact-more-card ${item.key === 'alerts' && unreadAlertCount ? 'has-alert-badge' : ''}" data-action="set-tab" data-tab="${item.key}">
              <span class="more-icon" style="color:${item.color}"><span class="more-glyph">${icon(item.icon)}</span></span>
              <span>${item.label}</span>
              ${badge}
            </button>`;
          }).join('')}
        </div>
      </div>
    </div>
  `;
}
function tabTitle() {
  const labels = { home:'Overview', roster:'Roster', inbox:'Chat', clock:'Time clock', clients:'Clients', team:'Team', docs:'Documents', quickglance:'Quick glance', alerts:'Alerts', account:'Account' };
  return labels[state.activeTab] || 'Overview';
}

function homeMetricCard(metric) {
  const dataAttrs = [];
  if (metric.action) dataAttrs.push(`data-action="${metric.action}"`);
  if (metric.tab) dataAttrs.push(`data-tab="${metric.tab}"`);
  if (metric.target) dataAttrs.push(`data-target="${metric.target}"`);
  return `<button class="v195-home-metric ${metric.icon ? 'has-icon' : ''}" ${dataAttrs.join(' ')}>
    ${metric.icon ? `<span class="v233-home-metric-icon ${metric.badge ? 'has-badge' : ''}">${icon(metric.icon)}${metric.badge ? `<em class="v233-home-metric-badge">${esc(String(metric.badge))}</em>` : ''}</span>` : ''}
    <strong>${esc(String(metric.value))}</strong>
    <span>${esc(metric.label)}</span>
    <small>${esc(metric.hint)}</small>
  </button>`;
}
function referenceRosterCardMarkup(shift, opts = {}) {
  const [soft, accent] = shiftTheme(shift);
  const address = esc((shift.location || '').split(',')[0] || 'Melbourne, Victoria');
  const secondary = opts.secondary ? `<small class="v213-roster-secondary">${esc(opts.secondary)}</small>` : '';
  const primaryAction = opts.primaryAction || 'start-shift';
  const primaryLabel = esc(opts.primaryLabel || 'Start shift');
  return `<article class="v213-roster-card ${opts.variant || ''}" style="--accent:${accent}; --soft:${soft}">
    <span class="v213-roster-card-edge" aria-hidden="true"></span>
    <div class="v213-roster-card-surface">
      <div class="v213-roster-card-top">
        <button class="v213-roster-card-copy" data-action="open-shift" data-shift-id="${shift.id}">
          <strong>${esc(clientNameForShift(shift))}</strong>
          <span>${address}</span>
          ${secondary}
        </button>
        <div class="v213-roster-card-time">${fmtTime(shift.start)}–${fmtTime(shift.end)}</div>
      </div>
      <div class="v213-roster-card-actions">
        <button class="tiny-btn v213-roster-btn" data-action="open-shift" data-shift-id="${shift.id}">Details</button>
        <button class="tiny-btn primary v213-roster-btn v213-roster-btn-primary" data-action="${primaryAction}" data-shift-id="${shift.id}">${primaryLabel}</button>
      </div>
    </div>
  </article>`;
}
function homeShiftRow(shift, user, opts = {}) {
  const isAdmin = opts.isAdmin || user.role === 'admin';
  const primaryLabel = isAdmin ? 'Edit shift' : (activeClock(user.id)?.shiftId === shift.id ? 'Open clock' : 'Start shift');
  const primaryAction = isAdmin ? 'edit-shift' : 'start-shift';
  return referenceRosterCardMarkup(shift, { variant:`home ${isAdmin ? 'admin' : 'employee'}`, primaryAction, primaryLabel });
}

function rosterCardMarkup(shift, opts = {}) {
  return referenceRosterCardMarkup(shift, opts);
}
function adminMobileSimpleRosterCard(shift) {
  const [soft, accent] = shiftTheme(shift);
  const employeeNames = shift.employeeIds.map(id => userById(id)?.name).filter(Boolean).join(', ') || 'Unassigned';
  return `<button class="v238-admin-mobile-card" style="--accent:${accent}; --soft:${soft}" data-action="edit-shift" data-shift-id="${shift.id}" aria-label="Edit shift for ${esc(employeeNames)}">
    <span class="v238-admin-mobile-card-edge" aria-hidden="true"></span>
    <div class="v238-admin-mobile-card-main">
      <div class="v238-admin-mobile-card-top">
        <strong>${esc(employeeNames)}</strong>
        <span class="v238-admin-mobile-card-time">${fmtTime(shift.start)}–${fmtTime(shift.end)}</span>
      </div>
      <small>${esc(clientNameForShift(shift))}</small>
    </div>
  </button>`;
}

function adminMobileRosterCardMarkup(shift) {
  const [soft, accent] = shiftTheme(shift);
  const employeeNames = shift.employeeIds.map(id => userById(id)?.name || '').filter(Boolean).join(', ') || 'Unassigned';
  const client = clientNameForShift(shift);
  return `<button class="v238-admin-mobile-roster-card" style="--accent:${accent}; --soft:${soft}" data-action="edit-shift" data-shift-id="${shift.id}" aria-label="Edit shift for ${esc(employeeNames)}">
    <span class="v238-admin-mobile-roster-glow" aria-hidden="true"></span>
    <div class="v238-admin-mobile-roster-top">
      <strong class="v238-admin-mobile-roster-staff">${esc(employeeNames)}</strong>
      <span class="v238-admin-mobile-roster-time">${fmtTime(shift.start)} – ${fmtTime(shift.end)}</span>
    </div>
    <small class="v238-admin-mobile-roster-client">${esc(client)}</small>
  </button>`;
}

function alertsForUser(user) {
  return (state.alerts || [])
    .filter(alert => alert.role === user.role || alert.role === 'all')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map(alert => ({ ...alert, type: 'alert' }));
}

function ensureAlertReadStore(userId = '') {
  if (!state.alertReadByUser || typeof state.alertReadByUser !== 'object') state.alertReadByUser = {};
  if (!userId) return {};
  if (!state.alertReadByUser[userId] || typeof state.alertReadByUser[userId] !== 'object') state.alertReadByUser[userId] = {};
  return state.alertReadByUser[userId];
}

function isAlertReadByUser(userId = '', alertId = '') {
  if (!userId || !alertId) return false;
  return !!ensureAlertReadStore(userId)[alertId];
}

function unreadAlertsForUser(user) {
  return alertsForUser(user).filter(alert => !isAlertReadByUser(user.id, alert.id));
}

function markAlertRead(alertId, userId = '', options = {}) {
  if (!alertId || !userId) return false;
  const store = ensureAlertReadStore(userId);
  if (store[alertId]) return false;
  store[alertId] = new Date().toISOString();
  if (options.save !== false) saveState();
  return true;
}

function importantAlertsForUser(user, limit = 4) {
  return alertsForUser(user).slice(0, limit);
}

function alertTone(item) {
  const body = String(item?.text || '').toLowerCase();
  if (item?.type === 'mention') return { className: 'mention', label: 'Message' };
  if (body.includes('approved')) return { className: 'approved', label: 'Approved' };
  if (body.includes('updated') || body.includes('changed')) return { className: 'updated', label: 'Update' };
  if (body.includes('pending') || body.includes('waiting') || body.includes('needs review')) return { className: 'pending', label: 'Pending' };
  return { className: 'notice', label: 'Alert' };
}
function renderQuickGlance(user) {
  const allAlerts = alertsForUser(user);
  const unreadAlerts = unreadAlertsForUser(user);
  return `
    <section class="page-stack v233-quick-glance-page">
      <section class="panel v233-quick-glance-hero">
        <div class="v233-quick-glance-copy">
          <div class="eyebrow">ALERTS FIRST</div>
          <h3>Quick glance</h3>
          <p>Review the latest important updates here first. Opening any update marks it as read and then takes you into the full alerts page.</p>
        </div>
        <div class="v233-quick-glance-stats">
          <div class="v233-quick-glance-stat emphasis">
            <span>Unread alerts</span>
            <strong>${unreadAlerts.length}</strong>
          </div>
          <div class="v233-quick-glance-stat">
            <span>Total alerts</span>
            <strong>${allAlerts.length}</strong>
          </div>
        </div>
      </section>

      <section class="panel v233-quick-glance-list-panel">
        <div class="panel-head v233-quick-glance-head">
          <div>
            <h3>Important updates</h3>
            <p>Unread items keep the alerts badge count on home until you open them.</p>
          </div>
          <button class="btn btn-secondary v233-quick-glance-open" data-action="set-tab" data-tab="alerts">Open alerts page</button>
        </div>
        <div class="v233-quick-glance-list">
          ${allAlerts.map(item => {
            const tone = alertTone(item);
            const isRead = isAlertReadByUser(user.id, item.id);
            return `
              <button type="button" class="v211-alert-glance-card v233-quick-alert-card ${tone.className} ${isRead ? 'is-read' : 'is-unread'}" data-action="open-glance-alert" data-item-type="alert" data-item-id="${item.id}">
                <div class="v211-alert-glance-icon">${icon('alerts')}</div>
                <div class="v211-alert-glance-copy">
                  <div class="v233-quick-alert-meta">
                    <span class="v222-alert-glance-chip ${tone.className}">${tone.label}</span>
                    <span class="v233-quick-alert-state ${isRead ? 'read' : 'unread'}">${isRead ? 'Read' : 'Unread'}</span>
                  </div>
                  <strong>${esc('Roster alert')}</strong>
                  <p>${esc(item.text)}</p>
                  <small>${fmtDateTime(item.createdAt)}</small>
                </div>
              </button>`;
          }).join('') || '<div class="empty">No important alerts right now.</div>'}
        </div>
      </section>
    </section>
  `;
}

function renderHome(user) {
  const isAdmin = user.role === 'admin';
  const firstName = esc((user.name || '').split(' ')[0] || user.name || 'User');
  const personalAll = shiftsForUser(user.id);
  const personalToday = personalAll.filter(s => s.date === state.rosterDate);
  const employeeSummary = employeeWeeklySummary(user.id);
  const unreadAlertCount = unreadAlertsForUser(user).length;
  const pendingCount = isAdmin
    ? state.manualRequests.filter(r => r.status === 'pending').length + (state.clockApprovals || []).filter(r => r.status === 'pending').length
    : employeeSummary.pendingManual.length + employeeSummary.pendingClock.length;
  const sortByStart = (items) => [...items].sort((a, b) => {
    const dateCompare = String(a.date || '').localeCompare(String(b.date || ''));
    if (dateCompare !== 0) return dateCompare;
    return String(a.start || '').localeCompare(String(b.start || ''));
  });
  const sourceToday = sortByStart(personalToday);
  const sourceAll = sortByStart(personalAll);
  const visibleShifts = sourceToday.slice(0, 4);
  const metrics = isAdmin
    ? [
        { value: sourceToday.length, label: "Today's shifts", hint: 'Jump to today', action: 'scroll-home-section', target: 'home-today-shifts' },
        { value: sourceAll.length, label: 'Your week', hint: 'Open roster', action: 'set-tab', tab: 'roster' },
        { value: state.clockRecords.filter(r => !r.clockOut).length, label: 'Clocked in now', hint: 'Open clock page', action: 'set-tab', tab: 'clock' },
        { value: pendingCount, label: 'Pending approvals', hint: 'Review pending items', action: 'open-pending-approvals' }
      ]
    : [
        { value: sourceToday.length, label: "Today's shifts", hint: 'Jump to today', action: 'scroll-home-section', target: 'home-today-shifts' },
        { value: sourceAll.length, label: 'Your shifts', hint: 'Open roster', action: 'set-tab', tab: 'roster' },
        { value: unreadAlertCount, label: 'Alerts', hint: 'Open quick glance', action: 'set-tab', tab: 'quickglance', icon: 'alerts', badge: unreadAlertCount > 0 ? unreadAlertCount : '' },
        { value: pendingCount, label: 'Pending approvals', hint: 'See pending timesheets', action: 'open-pending-approvals' }
      ];
  return `
    <section class="page-stack v195-home-page ${isAdmin ? 'role-admin' : 'role-employee'}">
      <section class="v195-home-hero">
        <div class="v195-home-hero-copy">
          <div class="eyebrow">${isAdmin ? 'ADMIN HUB' : 'EMPLOYEE HUB'}</div>
          <h1>Overview</h1>
        </div>
        <div class="v195-home-avatar">${initials(user.name)}</div>
      </section>

      <section class="panel v195-home-welcome">
        <div class="eyebrow">WELCOME BACK</div>
        <h2>${firstName}.</h2>
        <p>${isAdmin ? 'Your own roster, live clock activity, and approvals in one tighter home view.' : 'Your own shifts, alerts, and pending timesheets in one tighter home view.'}</p>

        <div class="v195-home-metrics">
          ${metrics.map(homeMetricCard).join('')}
        </div>
      </section>

      <section class="panel v195-home-today" id="home-today-shifts">
        <div class="v195-home-section-head">
          <div>
            <h3>Today's shifts</h3>
            <p>${sourceToday.length
              ? `${isAdmin ? 'Only Sophie’s rostered shifts' : 'Only your rostered shifts'} for ${fmtFullDate(state.rosterDate)}.`
              : `${isAdmin ? 'No shifts rostered for Sophie today.' : 'No shifts rostered for you today.'}`}</p>
          </div>
        </div>
        <div class="v195-home-shift-list v197-home-shift-list">
          ${visibleShifts.map(shift => homeShiftRow(shift, user, { isAdmin })).join('') || '<div class="empty">No shifts assigned for today.</div>'}
        </div>
      </section>
    </section>
  `;
}
function renderAdminRosterPreview() {
  return '';
}
function renderEmployeeRosterPreview(user) {
  return '';
}
function employeeShiftCard(shift, user, showDate=false) {
  const primaryLabel = activeClock(user.id)?.shiftId === shift.id ? 'Open clock' : 'Start shift';
  const secondary = showDate ? fmtDate(shift.date) : '';
  return rosterCardMarkup(shift, { primaryAction:'start-shift', primaryLabel, secondary, variant:'employee' });
}


function renderDesktopRosterQuickRail() {
  const items = [
    { key: 'home', label: 'Home', icon: 'home', color: '#6e8450' },
    { key: 'inbox', label: 'Chat', icon: 'inbox', color: '#8c6d35' },
    { key: 'clock', label: 'Clock', icon: 'clock', color: '#8d6b30' },
    { key: 'more', label: 'More', icon: 'more', color: '#6d7455' }
  ];
  return `
    <aside class="v183-desktop-roster-rail" aria-label="Desktop roster quick menu">
      <div class="v183-desktop-roster-rail-head">MENU</div>
      <div class="v183-desktop-roster-rail-list">
        ${items.map(item => `
          <button class="v183-desktop-roster-rail-btn ${state.activeTab === item.key ? 'active' : ''}" data-action="${item.key === 'more' ? 'open-more' : 'set-tab'}" ${item.key === 'more' ? '' : `data-tab="${item.key}"`}>
            <span class="v183-desktop-roster-rail-icon" style="color:${item.color}">${icon(item.icon)}</span>
            <span>${item.label}</span>
          </button>`).join('')}
      </div>
    </aside>
  `;
}

function renderDesktopAdminRosterTable() {
  const dates = weekDates(rosterWeekBase());
  const staff = state.users.filter(u => u.role === 'employee' && u.status !== 'archived');
  const weekStart = startOfWeek(rosterWeekBase());
  const weekEnd = endOfWeek(rosterWeekBase());
  const allWeekShifts = dates.flatMap(date => shiftsForDate(date));
  const totalHours = allWeekShifts.reduce((sum, shift) => sum + Math.max(0, minsBetween(shift.start, shift.end)), 0);
  const scheduledStaffIds = new Set(allWeekShifts.flatMap(shift => shift.employeeIds || []).filter(Boolean));
  const staffLoad = staff.map(person => ({
    person,
    count: allWeekShifts.filter(shift => (shift.employeeIds || []).includes(person.id)).length
  })).filter(item => item.count > 0).sort((a,b) => b.count - a.count || a.person.name.localeCompare(b.person.name));

  const formatWeekRange = (start, end) => {
    const startDate = isoToUtcDate(start, 12);
    const endDate = isoToUtcDate(end, 12);
    const startLabel = startDate.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' }).replace('.', '');
    const endLabel = endDate.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' }).replace('.', '');
    return `${startLabel} – ${endLabel}`;
  };

  const dayAccent = (index, isToday) => {
    const accents = [
      ['#eff5dd','#9fb36f','#62763d'],
      ['#f9efd9','#d8b060','#8a6434'],
      ['#efe7f9','#ac8fd5','#604583'],
      ['#dff0ec','#73b9a7','#2f7363'],
      ['#e7eefb','#7c9fdd','#38588f'],
      ['#f8e4ea','#dd8eab','#8f4865'],
      ['#ece7de','#b8a78f','#695b49']
    ];
    return isToday ? ['#e6f0d2','#90ab58','#46592c'] : accents[index % accents.length];
  };

  const shiftTheme = (shift) => {
    const map = {
      sand: { bg: 'linear-gradient(135deg,#a1c559 0%, #6f9b2e 100%)', border:'#6d9131', badge:'rgba(255,255,255,.18)', text:'#fff', sub:'rgba(255,255,255,.92)' },
      forest: { bg: 'linear-gradient(135deg,#f0c760 0%, #d79634 100%)', border:'#ca8b2f', badge:'rgba(255,255,255,.26)', text:'#3b2a10', sub:'rgba(59,42,16,.86)' },
      mauve: { bg: 'linear-gradient(135deg,#d575b7 0%, #a64c83 100%)', border:'#9a4479', badge:'rgba(255,255,255,.18)', text:'#fff', sub:'rgba(255,255,255,.92)' },
      gumleaf: { bg: 'linear-gradient(135deg,#55a8eb 0%, #2477cf 100%)', border:'#226bb8', badge:'rgba(255,255,255,.18)', text:'#fff', sub:'rgba(255,255,255,.92)' },
      charcoal: { bg: 'linear-gradient(135deg,#8ba15a 0%, #61753c 100%)', border:'#596b38', badge:'rgba(255,255,255,.18)', text:'#fff', sub:'rgba(255,255,255,.92)' },
      sage: { bg: 'linear-gradient(135deg,#8caf67 0%, #63894b 100%)', border:'#5c7c45', badge:'rgba(255,255,255,.18)', text:'#fff', sub:'rgba(255,255,255,.92)' }
    };
    return map[shift.theme] || map.sage;
  };

  const summaryCards = [
    { label: 'Weekly shifts', value: String(allWeekShifts.length), note: 'All rostered jobs this week' },
    { label: 'Team scheduled', value: String(scheduledStaffIds.size), note: `${staff.length} active employees total` },
    { label: 'Booked hours', value: fmtDuration(totalHours), note: 'Across all rostered shifts' }
  ].map(card => `
    <article class="v243-summary-card">
      <span class="v243-summary-label">${esc(card.label)}</span>
      <strong>${esc(card.value)}</strong>
      <small>${esc(card.note)}</small>
    </article>`).join('');

  const staffRibbon = staffLoad.length
    ? staffLoad.slice(0, 10).map(item => `
      <button class="v243-staff-chip" data-action="set-tab" data-tab="team" aria-label="Open team">
        <span class="v243-staff-chip-avatar">${esc(initials(item.person.name))}</span>
        <span class="v243-staff-chip-copy"><strong>${esc(item.person.name)}</strong><small>${item.count} shift${item.count === 1 ? '' : 's'}</small></span>
      </button>`).join('')
    : '<div class="v243-staff-empty">No staff assigned yet this week.</div>';

  const columns = dates.map((date, index) => {
    const items = shiftsForDate(date).sort((a,b) => String(a.start || '').localeCompare(String(b.start || '')));
    const isToday = date === todayISO();
    const [soft, accent, accentText] = dayAccent(index, isToday);
    const dayDate = isoToUtcDate(date, 12);
    const dayName = dayDate.toLocaleDateString('en-AU', { weekday: 'long', timeZone: 'Australia/Melbourne' });
    const dayNumber = dayDate.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' });
    return `
      <section class="v243-day-column ${isToday ? 'today' : ''}" style="--day-soft:${soft}; --day-accent:${accent}; --day-accent-text:${accentText}">
        <button class="v243-day-head" data-action="set-roster-date" data-date="${date}">
          <div class="v243-day-head-main">
            <span class="v243-day-name">${esc(dayName)}</span>
            <strong>${esc(dayNumber)}</strong>
          </div>
          <div class="v243-day-head-side">
            <small>${items.length} shift${items.length === 1 ? '' : 's'}</small>
            ${isToday ? '<em>Today</em>' : ''}
          </div>
        </button>
        <div class="v243-day-actions">
          <button class="v243-day-add" data-action="set-roster-date" data-date="${date}">Focus day</button>
          <button class="v243-day-add alt" data-action="open-add-shift">Add shift</button>
        </div>
        <div class="v243-day-card-list">
          ${items.length ? items.map(shift => {
            const theme = shiftTheme(shift);
            const employees = (shift.employeeIds || []).map(id => userById(id)?.name).filter(Boolean);
            const employeeMarkup = employees.length
              ? employees.map(name => `<span class="v243-employee-pill">${esc(name)}</span>`).join('')
              : '<span class="v243-employee-pill unassigned">Unassigned</span>';
            return `
              <article class="v243-shift-card" style="--shift-bg:${theme.bg}; --shift-border:${theme.border}; --shift-text:${theme.text}; --shift-sub:${theme.sub}; --shift-badge:${theme.badge}">
                <button class="v243-shift-card-main" data-action="open-shift" data-shift-id="${shift.id}">
                  <div class="v243-shift-topline">
                    <span class="v243-shift-time">${fmtTime(shift.start)} – ${fmtTime(shift.end)}</span>
                    <span class="v243-shift-hours">${fmtDuration(minsBetween(shift.start, shift.end))}</span>
                  </div>
                  <h4>${esc(clientNameForShift(shift))}</h4>
                  <p>${esc(shift.location || 'Location not added')}</p>
                  <div class="v243-shift-employees">${employeeMarkup}</div>
                </button>
                <div class="v243-shift-actions">
                  <button class="v243-shift-mini-btn" data-action="open-shift" data-shift-id="${shift.id}">Edit</button>
                </div>
              </article>`;
          }).join('') : `
            <div class="v243-day-empty">
              <span>${icon('calendar')}</span>
              <strong>No shifts planned</strong>
              <p>Keep this day clear or add a new roster entry.</p>
              <button class="v243-empty-add" data-action="open-add-shift">Add shift</button>
            </div>`}
        </div>
      </section>`;
  }).join('');

  return `
    <section class="v243-roster-studio">
      <header class="v243-roster-hero">
        <div class="v243-roster-hero-copy">
          <div class="eyebrow">ADMIN DESKTOP ROSTER</div>
          <h1>Roster studio</h1>
          <p>A fresh desktop planning board with bright day columns, clearer shift cards, and faster week-by-week rostering.</p>
        </div>
        <div class="v243-roster-hero-actions">
          <div class="v243-week-switcher">
            <button class="v243-week-btn" data-action="move-roster" data-offset="-7" aria-label="Previous week">←</button>
            <div class="v243-week-label">${formatWeekRange(weekStart, weekEnd)}</div>
            <button class="v243-week-btn" data-action="move-roster" data-offset="7" aria-label="Next week">→</button>
          </div>
          <button class="v243-primary-add" data-action="open-add-shift">+ New shift</button>
        </div>
      </header>

      <section class="v243-roster-summary-row">${summaryCards}</section>

      <section class="v243-staff-ribbon-wrap">
        <div class="v243-section-label-row">
          <div>
            <span class="eyebrow">TEAM LOAD</span>
            <h3>Who is rostered this week</h3>
          </div>
          <button class="v243-secondary-btn" data-action="set-tab" data-tab="team">Open team</button>
        </div>
        <div class="v243-staff-ribbon">${staffRibbon}</div>
      </section>

      <section class="v243-roster-board-wrap">
        <div class="v243-section-label-row compact">
          <div>
            <span class="eyebrow">WEEK BOARD</span>
            <h3>Plan shifts day by day</h3>
          </div>
          <div class="v243-board-tip">Click any shift card to edit it</div>
        </div>
        <div class="v243-roster-board">${columns}</div>
      </section>
    </section>
  `;
}

function dayCountLabel(count) {
  return `${count} shift${count === 1 ? '' : 's'}`;
}
function renderDatePill(date, count, compact = false) {
  const dayDate = isoToUtcDate(date, 12);
  const rawDayName = dayDate.toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'Australia/Melbourne' }).replace('.', '');
  const dayName = compact ? rawDayName.slice(0, 3) : rawDayName;
  const dayNumber = dayDate.toLocaleDateString('en-AU', { day: 'numeric', timeZone: 'Australia/Melbourne' });
  const monthNumber = dayDate.toLocaleDateString('en-AU', { month: 'numeric', timeZone: 'Australia/Melbourne' });
  const isActive = state.rosterDate === date;
  const isToday = todayISO() === date;
  return `<button class="date-pill ${compact ? 'compact' : ''} ${isActive ? 'active' : ''} ${isToday ? 'today' : ''}" data-action="set-roster-date" data-date="${date}"><strong>${dayName}</strong><span>${compact ? dayNumber : `${dayNumber}/${monthNumber}`}</span><small>${compact ? count : dayCountLabel(count)}</small>${isToday ? '<em class="today-dot">Today</em>' : ''}</button>`;
}

function renderMobileRosterHeader(user) {
  return `
    <header class="v186-mobile-roster-hero ${user.role === 'admin' ? 'admin' : 'employee'}">
      <div>
        <div class="eyebrow">${user.role === 'admin' ? 'ADMIN HUB' : 'EMPLOYEE HUB'}</div>
        <h1>Roster</h1>
      </div>
      <div class="v186-mobile-roster-avatar">${initials(user.name)}</div>
    </header>
  `;
}

function renderMobileRosterWeekCards(user, dates) {
  const countFor = date => user.role === 'admin' ? shiftsForDate(date).length : shiftsForUser(user.id).filter(s => s.date === date).length;
  return dates.map(date => {
    const d = isoToUtcDate(date, 12);
    const dayName = d.toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'Australia/Melbourne' }).replace('.', '');
    const dayNumber = d.toLocaleDateString('en-AU', { day: 'numeric', timeZone: 'Australia/Melbourne' });
    const count = countFor(date);
    const isActive = state.rosterDate === date;
    const isToday = date === todayISO();
    return `<button class="v186-mobile-day-card ${isActive ? 'active' : ''} ${isToday ? 'today' : ''}" data-action="set-roster-date" data-date="${date}"><strong>${esc(dayName)}</strong><span>${esc(dayNumber)}</span><small>${count}</small><em>${isToday ? 'Today' : `${count} shift${count === 1 ? '' : 's'}`}</em></button>`;
  }).join('');
}

function renderMobileAdminRoster(user) {
  const dates = weekDates(rosterWeekBase());
  const dayShifts = shiftsForDate(state.rosterDate).sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
  const totalWeekShifts = dates.reduce((sum, date) => sum + shiftsForDate(date).length, 0);
  return `
    <section class="v186-mobile-roster-page employee unified admin v238-admin-mobile-roster-page">
      ${renderMobileRosterHeader(user)}
      <section class="v186-mobile-roster-shell employee unified admin v238-admin-mobile-roster-shell">
        <div class="v186-mobile-roster-headline unified-headline admin-headline v238-admin-mobile-headline">
          <div>
            <h3>Roster</h3>
            <small class="v238-admin-mobile-headline-sub">Simple shift view — staff + time first</small>
          </div>
          <button class="v186-roster-add-btn" data-action="open-add-shift" aria-label="Add shift">${icon('plus')}</button>
        </div>
        <div class="v186-mobile-week-nav unified-week-nav">
          <button class="v186-nav-circle" data-action="move-roster" data-offset="-7" aria-label="Previous week">←</button>
          <div class="v186-week-pill">${fmtDate(startOfWeek(rosterWeekBase()))} – ${fmtDate(endOfWeek(rosterWeekBase()))}</div>
          <button class="v186-nav-circle" data-action="move-roster" data-offset="7" aria-label="Next week">→</button>
        </div>
        <div class="v186-mobile-days employee unified">${renderMobileRosterWeekCards(user, dates)}</div>
        <div class="v186-mobile-selected-row unified-selected-row"><strong>${fmtFullDate(state.rosterDate)}</strong><span>${dayShifts.length} shift${dayShifts.length === 1 ? '' : 's'}</span></div>
        ${dayShifts.length ? `<div class="v238-admin-mobile-roster-list">${dayShifts.map(s => adminMobileRosterCardMarkup(s)).join('')}</div>` : `<div class="v186-mobile-empty unified-empty"><span>🌿</span><p>No shifts for this day.</p><small>${totalWeekShifts} shifts in this week.</small><span>🌿</span></div>`}
      </section>
    </section>
  `;
}

function renderMobileEmployeeRoster(user) {
  const dates = weekDates(rosterWeekBase());
  const dayShifts = shiftsForUser(user.id).filter(s => s.date === state.rosterDate);
  return `
    <section class="v186-mobile-roster-page employee">
      ${renderMobileRosterHeader(user)}
      <section class="v186-mobile-roster-shell employee">
        <div class="v186-mobile-roster-headline no-action"><h3>My shifts</h3></div>
        <div class="v186-mobile-week-nav">
          <button class="v186-nav-circle" data-action="move-roster" data-offset="-7" aria-label="Previous week">←</button>
          <div class="v186-week-pill">${fmtDate(startOfWeek(rosterWeekBase()))} – ${fmtDate(endOfWeek(rosterWeekBase()))}</div>
          <button class="v186-nav-circle" data-action="move-roster" data-offset="7" aria-label="Next week">→</button>
        </div>
        <div class="v186-mobile-days employee">${renderMobileRosterWeekCards(user, dates)}</div>
        <div class="v186-mobile-selected-row"><strong>${fmtFullDate(state.rosterDate)}</strong><span>${dayShifts.length} shift${dayShifts.length === 1 ? '' : 's'}</span></div>
        ${dayShifts.length ? `<div class="v186-mobile-day-block compact-employee-roster-list v213-mobile-roster-list">${dayShifts.map(s => rosterCardMarkup(s, { primaryAction:'start-shift', primaryLabel:(activeClock(user.id)?.shiftId === s.id ? 'Open clock' : 'Start shift'), variant:'employee mobile' })).join('')}</div>` : `<div class="v186-mobile-empty"><span>🌿</span><p>No shifts for this day.</p><span>🌿</span></div>`}
      </section>
    </section>
  `;
}

function renderRoster(user) {
  const dates = weekDates(state.rosterDate);
  if (user.role === 'admin') {
    if (!isMobile()) {
      return renderDesktopAdminRosterTable();
    }
    return renderMobileAdminRoster(user);
  }
  const dayShifts = shiftsForUser(user.id).filter(s=>s.date===state.rosterDate);
  if (isMobile()) {
    return renderMobileEmployeeRoster(user);
  }
  return `
    <section class="page-stack">
      <div class="panel colorful-roster-panel calendar-panel calendar-panel-refined">
        <div class="panel-head roster-panel-head-refined"><div><div class="eyebrow">EMPLOYEE HUB</div><h3>Roster</h3></div></div>
        <div class="mobile-week-nav desktop-week-nav">
          <button class="circle-btn week-nav-btn" data-action="move-roster" data-offset="-7" aria-label="Previous week">←</button>
          <div class="week-pill mobile-week-pill">${fmtDate(startOfWeek(rosterWeekBase()))} – ${fmtDate(endOfWeek(rosterWeekBase()))}</div>
          <button class="circle-btn week-nav-btn" data-action="move-roster" data-offset="7" aria-label="Next week">→</button>
        </div>
        <div class="week-strip employee-week-strip colorful-week-strip roster-date-strip desktop-date-strip-wide">
          ${dates.map(d => renderDatePill(d, shiftsForUser(user.id).filter(s=>s.date===d).length)).join('')}
        </div>
        <div class="selected-date-heading selected-date-heading-refined"><strong>${fmtFullDate(state.rosterDate)}</strong><span>${dayShifts.length} shift${dayShifts.length===1?'':'s'}</span></div>
        <div class="employee-shift-grid colorful-employee-grid">
          ${dayShifts.map(s => employeeShiftCard(s, user, false)).join('') || '<div class="empty calendar-empty-state">No shifts for this date.</div>'}
        </div>
      </div>
    </section>
  `;
}

function renderClock(user) {
  if (user.role === 'admin') {
    const rows = adminTimesheetRows();
    const selectedAdminTimesheetId = adminTimesheetSelectedUserId();
    const selectedAdminTimesheetRow = adminTimesheetRowForUser(selectedAdminTimesheetId);
    const pendingClock = (state.clockApprovals || []).filter(r => r.status === 'pending');
    const pendingManual = state.manualRequests.filter(r=>r.status==='pending');
    const totalPendingMinutes = rows.reduce((sum, row) => sum + row.pendingMinutes, 0);
    return `
      <section class="page-stack v210-section-stack">
        <section class="panel v210-admin-clock-panel">
          <div class="v210-section-hero">
            <div>
              <div class="eyebrow">Clock approvals</div>
              <h3>Admin clock</h3>
              <p>Review live submissions, approve pending entries quickly, and keep payroll cleaner.</p>
            </div>
          </div>
          <div class="v210-stat-row v210-clock-stats">
            <article class="v210-stat-card"><strong>${state.clockRecords.filter(r=>!r.clockOut).length}</strong><span>Clocked in now</span></article>
            <article class="v210-stat-card"><strong>${pendingClock.length}</strong><span>Clock approvals</span></article>
            <article class="v210-stat-card"><strong>${pendingManual.length}</strong><span>Manual edits</span></article>
            <article class="v210-stat-card"><strong>${totalPendingMinutes ? fmtDuration(totalPendingMinutes) : '0h 00m'}</strong><span>Pending time</span></article>
          </div>
          <section class="v210-clock-block v223-approvals-block" id="admin-pending-approvals">
            <div class="v210-clock-block-head v223-approvals-head"><div><h4>Pending approvals</h4><p>Review clock submissions and manual corrections in a cleaner list.</p></div>${pendingClock.length || pendingManual.length ? `<button class="v223-approve-all-link" data-action="approve-all-pending">Approve all pending</button>` : ''}</div>
            <div class="v210-approval-list v223-approval-list">
              ${pendingClock.map(r => { const person = userById(r.userId); const shift = r.shiftId ? shiftById(r.shiftId) : null; const kmText = r.kilometers ? `${Number(r.kilometers)} km` : ''; const noteText = summarizeText(r.notes || '', 88); return `<article class="v210-approval-card v223-approval-card v236-approval-card"><div class="v223-approval-main"><div class="v223-approval-top"><div><strong>${esc(person?.name || '')}</strong><span>${esc(r.clientName || clientNameForShift(shift || { clientId: r.clientId }))}</span></div><em class="v223-approval-badge">Clock</em></div><div class="v223-approval-meta"><span>${fmtDate(r.date)}</span><span>${fmtTime(timeSlice(r.clockIn))} – ${fmtTime(timeSlice(r.clockOut))}</span><span>${fmtDuration(pendingClockMinutes(r))}</span></div><small class="v223-approval-note">${esc((r.location || '').split(',')[0] || 'Location not set')}${kmText ? ` · ${esc(kmText)}` : ''}</small>${noteText ? `<p class="v236-approval-preview-note">${esc(noteText)}</p>` : ''}</div><div class="v223-approval-actions"><button class="v223-approval-link approve" data-action="approve-clock-approval" data-approval-id="${r.id}">Approve</button><span aria-hidden="true">•</span><button class="v223-approval-link" data-action="decline-clock-approval" data-approval-id="${r.id}">Decline</button></div></article>`; }).join('')}
              ${pendingManual.map(r => `<article class="v210-approval-card v223-approval-card"><div class="v223-approval-main"><div class="v223-approval-top"><div><strong>${esc(userById(r.userId)?.name || '')}</strong><span>${esc(r.relatedName || 'Manual entry')}</span></div><em class="v223-approval-badge manual">Edit request</em></div><div class="v223-approval-meta"><span>${fmtDate(r.date)}</span><span>${fmtTime(r.start)} – ${fmtTime(r.end)}</span><span>${fmtDuration(minsBetween(r.start, r.end))}</span></div><small class="v223-approval-note">${esc(r.notes || 'Correction request')}</small></div><div class="v223-approval-actions"><button class="v223-approval-link approve" data-action="approve-request" data-request-id="${r.id}">Approve</button><span aria-hidden="true">•</span><button class="v223-approval-link" data-action="decline-request" data-request-id="${r.id}">Decline</button></div></article>`).join('')}
              ${!pendingClock.length && !pendingManual.length ? '<div class="empty">No pending approvals right now.</div>' : ''}
            </div>
          </section>
          <section class="v210-clock-block v222-admin-timesheet-block v239-admin-timesheet-block">
            <div class="v210-clock-block-head v222-admin-timesheet-block-head v239-admin-timesheet-block-head"><div><h4>Employee timesheets</h4><p>Open each shift from Monday to Friday, review the exact hours, and fix any entry as admin.</p></div></div>
            <div class="v210-admin-week-row v222-admin-timesheet-week-row">
              <button class="v210-admin-week-btn" data-action="move-admin-timesheet-week" data-offset="-7" aria-label="Previous week">‹</button>
              <div class="v210-admin-week-pill">${fmtDate(weekDates(state.rosterWeekAnchor || todayISO())[0])} - ${fmtDate(weekDates(state.rosterWeekAnchor || todayISO())[4])}</div>
              <button class="v210-admin-week-btn" data-action="move-admin-timesheet-week" data-offset="7" aria-label="Next week">›</button>
            </div>
            ${isMobile() ? renderAdminTimesheetSingleRow(selectedAdminTimesheetRow) : `<div class="v210-timesheet-grid v222-admin-timesheet-grid">${rows.map(row => `<article class="v210-timesheet-card v222-admin-timesheet-card"><div class="v210-timesheet-card-head v222-admin-timesheet-card-head"><div><strong>${esc(row.person.name)}</strong><span>${row.weekEntryCount} ${row.weekEntryCount === 1 ? 'shift' : 'shifts'} in this work week</span></div><div class="v222-admin-timesheet-top-stats"><span>${fmtDuration(row.approvedMinutes)} approved</span><span>${fmtDuration(row.pendingMinutes)} pending</span></div></div><div class="v222-admin-timesheet-days">${row.days.map(day => `<section class="v222-admin-day-group ${day.entries.length ? '' : 'empty'}"><div class="v222-admin-day-head"><strong>${esc(day.dayName)} ${fmtDate(day.date)}</strong><span>${day.entries.length} ${day.entries.length === 1 ? 'job' : 'jobs'}</span></div>${day.entries.length ? `<div class="v222-admin-entry-list">${day.entries.map(entry => `<button type="button" class="v222-admin-entry-row ${entry.statusClass}" data-action="open-admin-timesheet-entry" data-entry-type="${entry.entryType}" data-entry-id="${entry.id}"><div class="v222-admin-entry-main"><strong>${esc(entry.jobName)}</strong><span>${esc(entry.locationShort)}</span></div><div class="v222-admin-entry-side"><span class="v222-admin-entry-time">${fmtTime(entry.start)} - ${fmtTime(entry.end)}</span><small>${fmtDuration(entry.minutes)} · ${esc(entry.statusLabel)}</small></div></button>`).join('')}</div>` : `<div class="v222-admin-day-empty">No shifts logged.</div>`}</section>`).join('')}</div></article>`).join('')}</div>`}
          </section>
        </section>
      </section>
    `;
  }


  if (state.clockView === 'submit-review' && state.clockSubmissionDraft) {
    const draft = state.clockSubmissionDraft;
    const relatedShift = draft.shiftId ? shiftById(draft.shiftId) : null;
    const clientName = draft.clientName || (relatedShift ? clientNameForShift(relatedShift) : clientById(draft.clientId)?.name || 'Shift');
    const draftDuration = pendingClockMinutes(draft);
    return `
      <section class="page-stack v236-clock-submit-page">
        <section class="panel v236-clock-submit-panel">
          <div class="v236-clock-submit-head">
            <div>
              <div class="eyebrow">Shift finished</div>
              <h3>Review before sending</h3>
              <p>Your shift has ended. Check the details, add kilometres and notes, then send the approval request.</p>
            </div>
            <div class="v236-clock-submit-head-actions">
              <button class="btn btn-secondary v236-ghost-btn" data-action="toggle-clock-submit-details">${state.showClockSubmissionDetails ? 'Hide details' : 'See details'}</button>
              <button class="btn btn-secondary v236-ghost-btn" data-action="open-timesheet-review">Open timesheet</button>
            </div>
          </div>
          ${state.showClockSubmissionDetails ? `<div class="v236-clock-submit-summary-grid">
            <article class="v236-clock-submit-summary-card"><span>Job</span><strong>${esc(clientName)}</strong><small>${fmtFullDate(draft.date)}</small></article>
            <article class="v236-clock-submit-summary-card"><span>Worked time</span><strong>${fmtTime(timeSlice(draft.clockIn))} – ${fmtTime(timeSlice(draft.clockOut))}</strong><small>${fmtDuration(draftDuration)}</small></article>
            <article class="v236-clock-submit-summary-card"><span>Location</span><strong>${esc((draft.location || relatedShift?.location || 'Location not set').split(',')[0])}</strong><small>${esc(draft.location || relatedShift?.location || 'Add details below if needed')}</small></article>
          </div>` : ''}
          <form id="clock-submit-form" class="v236-clock-submit-form">
            <div class="form-grid two v236-clock-submit-grid">
              <label><span>Clock-in time</span><select name="start">${TIME_OPTIONS.map(t=>`<option value="${t}" ${timeSlice(draft.clockIn) === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
              <label><span>Clock-out time</span><select name="end">${TIME_OPTIONS.map(t=>`<option value="${t}" ${timeSlice(draft.clockOut) === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
              <label><span>Location</span><input list="address-book" name="location" value="${esc(draft.location || relatedShift?.location || '')}" placeholder="Shift address"></label>
              <label><span>Enter kilometres for this job</span><input name="kilometers" type="number" min="0" step="0.1" value="${esc(draft.kilometers || '')}" placeholder="0.0"></label>
            </div>
            <label><span>Shift details or notes for admin</span><textarea name="notes" placeholder="Add anything important about this job, travel, timing, or adjustments.">${esc(draft.notes || '')}</textarea></label>
            <div class="v236-clock-submit-footer">
              <div class="v236-clock-submit-tip">You can adjust the times here before sending. If something still needs work later, open Timesheet review and send another correction request.</div>
              <div class="form-actions end v236-clock-submit-actions"><button type="button" class="btn btn-secondary v236-ghost-btn" data-action="back-to-clock-main">Back</button><button type="submit" class="btn btn-primary v236-primary-btn">Send for approval</button></div>
            </div>
          </form>
        </section>
      </section>
    `;
  }

  if (state.clockView === 'review') {
    const weekBase = state.reviewWeekAnchor || todayISO();
    const weekDatesList = weekDates(weekBase);
    const summary = employeeWeeklySummary(user.id);
    const entries = weekDatesList.flatMap(date => {
      const shifts = shiftsForUser(user.id).filter(s => s.date === date);
      return shifts.map(shift => {
        const approved = state.clockRecords.find(r => r.userId === user.id && r.shiftId === shift.id && r.clockOut);
        const pendingClock = (state.clockApprovals || []).find(r => r.userId === user.id && r.shiftId === shift.id && r.status === 'pending');
        const pendingManual = state.manualRequests.find(r => r.userId === user.id && r.relatedShiftId === shift.id && r.status === 'pending');
        return { date, shift, approved, pendingClock, pendingManual };
      });
    });
    return `
      <section class="page-stack v210-section-stack">
        <section class="panel v210-timesheet-review-panel">
          <div class="v210-review-head"><button class="btn btn-secondary" data-action="back-to-clock-main">Back</button><div><div class="eyebrow">Review timesheet</div><h3>Edit time entries</h3><p>Scroll week by week and send corrections to admin if you missed a clock in or clock out.</p></div></div>
          <div class="v210-admin-week-row v210-review-week-row">
            <span class="v210-week-line"></span>
            <button class="v210-admin-week-btn" data-action="move-review-week" data-offset="-7" aria-label="Previous week">‹</button>
            <div class="v210-admin-week-pill"><span class="v210-week-icon">${icon('calendar')}</span><strong>${weekRangeLabel(weekBase)}</strong></div>
            <button class="v210-admin-week-btn" data-action="move-review-week" data-offset="7" aria-label="Next week">›</button>
            <span class="v210-week-line"></span>
          </div>
          <div class="v210-stat-row">
            <article class="v210-stat-card"><strong>${fmtDuration(summary.approvedMinutes)}</strong><span>Approved</span></article>
            <article class="v210-stat-card"><strong>${fmtDuration(summary.pendingMinutes)}</strong><span>Pending</span></article>
            <article class="v210-stat-card"><strong>${entries.length}</strong><span>Rostered shifts</span></article>
          </div>
          <div class="v210-review-list">
            ${entries.map(entry => {
              const status = entry.pendingManual ? 'Pending correction' : entry.pendingClock ? 'Pending clock approval' : entry.approved ? 'Approved entry' : 'Needs review';
              const timeText = entry.pendingManual ? `${fmtTime(entry.pendingManual.start)} – ${fmtTime(entry.pendingManual.end)}` : entry.pendingClock ? `${fmtTime(timeSlice(entry.pendingClock.clockIn))} – ${fmtTime(timeSlice(entry.pendingClock.clockOut))}` : entry.approved ? `${fmtTime(timeSlice(entry.approved.clockIn))} – ${fmtTime(timeSlice(entry.approved.clockOut))}` : `${fmtTime(entry.shift.start)} – ${fmtTime(entry.shift.end)}`;
              return `<article class="v210-review-card"><div class="v210-review-card-top"><div><strong>${esc(clientNameForShift(entry.shift))}</strong><span>${fmtFullDate(entry.date)}</span></div><span class="v210-role-pill ${status === 'Approved entry' ? 'admin' : 'employee'}">${status}</span></div><div class="v210-review-card-meta"><span>${timeText}</span><span>${esc((entry.shift.location || '').split(',')[0] || 'Melbourne')}</span></div><div class="v210-review-card-actions"><button class="tiny-btn primary" data-action="edit-timesheet-entry" data-shift-id="${entry.shift.id}">Edit entry</button></div></article>`;
            }).join('') || '<div class="empty">No rostered shifts for this week.</div>'}
          </div>
        </section>
      </section>
    `;
  }

  const summary = employeeWeeklySummary(user.id);
  const active = activeClock(user.id);
  const todaysShift = shiftsForUser(user.id).find(s => s.date === state.rosterDate) || shiftsForUser(user.id)[0];
  const activeShift = active?.shiftId ? shiftById(active.shiftId) : todaysShift;
  const primaryClient = activeShift ? clientNameForShift(activeShift) : 'Manual time entry';
  const shiftDuration = activeShift ? minsBetween(activeShift.start, activeShift.end) : 0;
  const clockFace = active ? fmtLiveClockFaceFromIso(active.clockIn) : `${fmtClockFace(shiftDuration)}:00`;
  const clockLabel = active ? 'HRS · MINS · SECS' : 'HRS · MINS';
  const clockWindow = activeShift ? `${fmtTime(activeShift.start)} – ${fmtTime(activeShift.end)}` : 'Open correction form';
  const shiftDateLabel = activeShift ? fmtDate(activeShift.date).replace(',', '') : 'No shift selected';
  const clockAction = active ? 'clock-out' : (todaysShift ? 'start-shift' : 'open-manual-request');
  const clockActionLabel = active ? 'End shift' : (todaysShift ? 'Clock in' : 'Open form');
  const clockActionHint = active ? 'End your shift, review the details, then send it for approval.' : (todaysShift ? 'Tap to clock in and start your day.' : 'Open a corrected time entry.');
  const draftBanner = !active && state.clockSubmissionDraft ? `
      <section class="panel v236-clock-draft-banner">
        <div class="v236-clock-draft-copy"><div class="eyebrow">Shift review waiting</div><strong>Finish your last shift submission</strong><p>Your shift has ended but has not been sent to admin yet. Open it, adjust the details, and send it when ready.</p></div>
        <button class="btn btn-primary v236-primary-btn" data-action="resume-clock-submit-review">Continue review</button>
      </section>` : '';
  return `
    <section class="page-stack employee-clock-page employee-clock-v169 refined-employee-clock-page">
      ${draftBanner}
      <section class="clock-hero-shell-v169">
        <article class="clock-hero-card-v169">
          <div class="clock-hero-head-v214">
            <div class="clock-hero-copy-v169">
              <div class="eyebrow">Employee clock</div>
              <h3>${active ? 'Shift in progress' : 'Ready to clock in'}</h3>
              <p>${active ? 'Your live timer is running. Finish when your shift is complete and it will move to admin approval.' : 'Quick and easy clock screen for mobile and desktop.'}</p>
            </div>
            <div class="clock-hero-head-actions-v214">
              <button class="btn clock-edit-timesheet-btn-v214" data-action="open-timesheet-review"><span class="clock-edit-timesheet-icon-v216" aria-hidden="true">${icon('calendar')}</span><span class="clock-edit-timesheet-label-v216">Edit timesheet</span></button>
            </div>
          </div>
          <button class="clock-stage-panel-v169 ${active ? 'active' : ''}" data-action="${clockAction}" ${todaysShift && !active ? `data-shift-id="${todaysShift.id}"` : ''}>
            <div class="clock-stage-top-v169"><div class="clock-stage-title-v169"><span></span><strong>${active ? 'SHIFT IN PROGRESS' : 'START SHIFT'}</strong><span></span></div><p>${clockActionHint}</p><div class="clock-stage-meta-v174"><strong>${esc(primaryClient)}</strong><span>${shiftDateLabel} · ${clockWindow}</span><small>${esc(active?.location || activeShift?.location || 'Melbourne, Victoria')}</small></div></div>
            <div class="clock-stage-body-v169"><div class="clock-stage-waves-v169" aria-hidden="true"></div><div class="clock-stage-leaves-v169 left" aria-hidden="true"></div><div class="clock-stage-leaves-v169 right" aria-hidden="true"></div><div class="clock-orb-v169 ${active ? 'active' : ''}"><div class="clock-orb-inner-v169"><span class="clock-orb-badge-v169" aria-hidden="true">${icon('clock')}</span><strong class="live-clock-output" ${active ? `data-clock-in="${active.clockIn}" data-format="clock-face"` : ''}>${clockFace}</strong><span class="clock-orb-sub-v169">${clockLabel}</span><em>${clockWindow}</em></div><span class="clock-orb-arc-v169" aria-hidden="true"></span><span class="clock-orb-knob-v169" aria-hidden="true"></span></div></div>
            <div class="clock-stage-cta-v169"><span class="clock-stage-cta-copy-v169">${clockActionLabel}</span><span class="clock-stage-cta-icon-v169" aria-hidden="true">${icon('directions')}</span></div>
            <div class="clock-stage-security-v169"><span class="clock-stage-security-dot-v169" aria-hidden="true"></span><span>${active ? 'Live timer running' : 'Your clock in is secure'}</span></div>
          </button>
        </article>
        <section class="clock-metrics-grid-v169">
          <div class="metric-card clock-metric-card-v169"><strong>${fmtDuration(summary.approvedMinutes)}</strong><span>Approved hours</span></div>
          <div class="metric-card clock-metric-card-v169"><strong>${money(summary.approvedPay)}</strong><span>Approved pay</span></div>
          <div class="metric-card clock-metric-card-v169"><strong>${fmtDuration(summary.pendingMinutes)}</strong><span>Pending approval</span></div>
          <div class="metric-card clock-metric-card-v169"><strong>${money(summary.pendingPay)}</strong><span>Pending est.</span></div>
        </section>
      </section>
      <section class="panel clean-timesheet-panel weekly-timesheet-spotlight timesheet-hero-card-v200 timesheet-hero-card-v201 timesheet-hero-card-v202 timesheet-hero-card-v205 timesheet-hero-card-v206">
        <div class="timesheet-hero-bar timesheet-spotlight-head timesheet-hero-stack-v200 timesheet-hero-stack-v201 timesheet-hero-stack-v202 timesheet-hero-stack-v205 timesheet-hero-stack-v206">
          <div class="timesheet-heading-copy timesheet-heading-copy-v200 timesheet-heading-copy-v201 timesheet-heading-copy-v202 timesheet-heading-copy-v205 timesheet-heading-copy-v206"><div class="eyebrow">Weekly summary</div><h3>This week’s timesheet</h3></div>
          <div class="timesheet-review-card-v201 timesheet-review-card-v202 timesheet-review-card-v205 timesheet-review-card-v206"><div class="timesheet-review-icon-v201 timesheet-review-icon-v202 timesheet-review-icon-v205 timesheet-review-icon-v206" aria-hidden="true">${icon('clock')}</div><div class="timesheet-review-copy-v201 timesheet-review-copy-v202 timesheet-review-copy-v205 timesheet-review-copy-v206"><strong>Review and edit timesheet</strong><small>Open your shifts and send a correction to admin</small></div><div class="timesheet-review-side-v205 timesheet-review-side-v206"><button class="btn timesheet-review-action-v201 timesheet-review-action-v202 timesheet-review-action-v205 timesheet-review-action-v206" data-action="open-timesheet-review">Review <span aria-hidden="true">→</span></button></div></div>
        </div>
      </section>
      <section class="panel clean-timesheet-panel approved-timesheet-panel-v200"><div class="panel-head compact-panel-head timesheet-spotlight-head approved-timesheet-head-v200"><div><div class="eyebrow">Approved this week</div><h3>${fmtDuration(summary.approvedMinutes)}</h3><p>${money(summary.approvedPay)} approved pay</p></div></div><div class="timesheet-list polished-timesheet-list">${summary.approved.map(r => `<article class="timesheet-entry polished-timesheet-entry"><div><strong>${fmtDate(r.date)}</strong><span>${fmtTime(timeSlice(r.clockIn))} – ${fmtTime(timeSlice(r.clockOut))}</span></div><div><strong>${fmtDuration(recordMinutes(r))}</strong><small>${money(recordMinutes(r)/60*HOURLY_RATE)}</small></div></article>`).join('') || '<div class="empty">No approved entries in this week yet.</div>'}</div></section>
      <section class="panel clean-timesheet-panel approval-timesheet-spotlight" id="employee-pending-approvals"><div class="panel-head compact-panel-head timesheet-spotlight-head"><div><h3>Submitted for approval</h3></div></div><div class="request-list polished-request-list">${summary.pendingClock.map(r => `<article class="request-card approval-card employee-pending-card polished-request-card v236-pending-request-card"><div><strong>${esc(r.clientName || clientById(r.clientId)?.name || 'Shift')}</strong><span>${fmtDate(r.date)} · ${fmtTime(timeSlice(r.clockIn))} – ${fmtTime(timeSlice(r.clockOut))}</span><small>${fmtDuration(pendingClockMinutes(r))} · Clock submission pending approval${r.kilometers ? ` · ${esc(String(r.kilometers))} km` : ''}${r.notes ? ` · ${esc(summarizeText(r.notes, 56))}` : ''}</small></div><div><strong>Pending</strong><small>${money(pendingClockMinutes(r)/60*HOURLY_RATE)} est.</small></div></article>`).join('')}${summary.pendingManual.map(r => `<article class="request-card polished-request-card"><div><strong>${fmtDate(r.date)}</strong><span>${fmtTime(r.start)} – ${fmtTime(r.end)}</span><small>${esc(r.relatedName || '')}</small></div><div><strong>Pending</strong><small>${money(minsBetween(r.start,r.end)/60*HOURLY_RATE)} est.</small></div></article>`).join('')}${!summary.pendingClock.length && !summary.pendingManual.length ? '<div class="empty">No items waiting for approval.</div>' : ''}</div></section>
    </section>
  `;
}

function visibleThreads(user) {
  return state.threads.filter(t => t.memberIds.includes(user.id));
}
function currentThread(user) {
  return visibleThreads(user).find(t=>t.id===state.selectedThreadId) || visibleThreads(user)[0] || null;
}
function threadTitle(thread, user) {
  if (!thread) return '';
  if (thread.type === 'team') return thread.name;
  const other = thread.memberIds.find(id=>id!==user.id);
  return userById(other)?.name || thread.name;
}

function ensureDirectThread(a, b) {
  const ids = [a, b].sort();
  let thread = state.threads.find(t => t.type === 'dm' && [...t.memberIds].sort().join('|') === ids.join('|'));
  if (!thread) {
    const other = userById(b);
    thread = {
      id: uid('dm'),
      type: 'dm',
      name: other?.name || 'Direct message',
      memberIds: ids,
      messages: []
    };
    state.threads.unshift(thread);
  }
  return thread;
}

function openDirectMessage(otherUserId) {
  const user = currentUser();
  if (!user || !otherUserId || otherUserId === user.id) return;
  const thread = ensureDirectThread(user.id, otherUserId);
  state.selectedThreadId = thread.id;
  state.activeTab = 'inbox';
  state.mobileThreadOpen = true;
  state.showChatStarter = false;
  saveState();
  render();
}

function renderAttachmentPills(attachments = []) {
  if (!attachments.length) return '';
  return `<div class="message-attachments">${attachments.map(file => `<span class="attachment-pill">${esc(file.name || 'Attachment')}</span>`).join('')}</div>`;
}
function renderInbox(user) {
  const threads = visibleThreads(user);
  const thread = currentThread(user);
  const mobileOpen = state.mobileThreadOpen && isMobile();
  const otherEmployees = state.users.filter(u => u.role === 'employee' && u.status === 'active' && u.id !== user.id);
  const starterHtml = state.showChatStarter ? `
      <div class="chat-starter-sheet">
        ${user.role === 'employee' ? `<button class="starter-row" data-action="message-admin"><span class="starter-icon">${icon('account')}</span><span><strong>Message admin</strong><small>Open a direct chat with Sophie</small></span></button>` : ''}
        <button class="starter-row" data-action="open-team-chat"><span class="starter-icon">${icon('team')}</span><span><strong>All staff group chat</strong><small>Open the shared team conversation</small></span></button>
        ${user.role === 'admin' ? otherEmployees.map(person => `<button class="starter-row" data-action="open-chat-user" data-user-id="${person.id}"><span class="starter-icon">${icon('inbox')}</span><span><strong>${esc(person.name)}</strong><small>${esc(person.title || 'Employee')}</small></span></button>`).join('') : ''}
      </div>` : '';
  const listHtml = `
    <div class="inbox-list-panel ${mobileOpen ? 'hide-mobile' : ''}">
      <div class="chat-toolbar">
        <div class="chat-title-wrap"><h3>Conversations</h3></div>
        <div class="chat-toolbar-actions"><button class="chat-toolbar-btn" type="button" aria-label="New chat" data-action="toggle-chat-starter">${icon('plus')}</button></div>
      </div>
      ${starterHtml}
      <div class="chat-search-row compact-chat-search-row">
        <input class="search-input compact-chat-search" id="thread-search" placeholder="Search conversations" />
      </div>
      <div class="chat-filter-row"><span class="filter-chip active">All</span><span class="filter-chip">Unread</span><span class="filter-chip">Teams</span></div>
      <div class="thread-list colorful-threads modern-thread-list">
        ${threads.map((t, index) => {
          const last = t.messages[t.messages.length-1];
          const isTeam = t.type === 'team';
          const colors = ['#7b96a4','#f28c61','#4ca0e8','#a00cff','#b8166a','#f0be2d','#6eb08b'];
          const color = colors[index % colors.length];
          return `
            <button class="thread-row modern-thread ${thread?.id===t.id?'active':''} ${isTeam ? 'team' : 'person'}" data-action="open-thread" data-thread-id="${t.id}">
              <span class="thread-avatar modern-avatar" style="--thread-color:${color}">${isTeam ? icon('team') : initials(threadTitle(t, user))}</span>
              <span class="thread-copy modern-thread-copy"><strong>${esc(threadTitle(t,user))}</strong><small>${esc(last?.text || '')}</small></span>
              <span class="thread-meta"><em>${last ? new Date(last.createdAt).toLocaleDateString('en-AU',{weekday:'short'}) : ''}</em></span>
            </button>`;
        }).join('')}
      </div>
    </div>`;
  const attachmentMenu = state.showAttachmentSheet ? `
      <div class="attachment-sheet">
        <button class="attachment-option" type="button" data-action="pick-attachment" data-kind="image">Photo</button>
        <button class="attachment-option" type="button" data-action="pick-attachment" data-kind="video">Video</button>
        <button class="attachment-option" type="button" data-action="pick-attachment" data-kind="file">File</button>
      </div>` : '';
  const pendingAttachments = state.composerAttachments?.length ? `<div class="composer-attachments">${state.composerAttachments.map((file, i) => `<span class="attachment-pill">${esc(file.name)} <button type="button" class="attachment-remove" data-action="remove-attachment" data-index="${i}">×</button></span>`).join('')}</div>` : '';
  const threadHtml = thread ? `
    <div class="inbox-thread-panel ${mobileOpen ? 'show-mobile' : ''}">
      <div class="thread-head colorful-thread-head app-chat-head">
        ${isMobile() ? '<button class="btn btn-secondary btn-icon-only" data-action="back-inbox">←</button>' : ''}
        <div class="avatar mini modern-chat-avatar">${thread.type==='team' ? icon('team') : initials(threadTitle(thread,user))}</div>
        <div class="thread-head-copy"><strong>${esc(threadTitle(thread,user))}</strong><p>${thread.type==='team' ? 'Team chat' : 'Direct message'}</p></div>
      </div>
      <div class="message-stack colorful-messages pinned-chat-stack">
        ${thread.messages.map(msg => {
          const mine = msg.authorId === user.id;
          const author = esc(userById(msg.authorId)?.name || '');
          return `<article id="message-${msg.id}" class="message-bubble modern-bubble ${mine?'mine':'theirs'} ${state.focusMessageId === msg.id ? 'selected' : ''}">${!mine ? `<strong class="bubble-author">${author}</strong>` : ''}${msg.text ? `<p>${esc(msg.text)}</p>` : ''}${renderAttachmentPills(msg.attachments || [])}<div class="bubble-time-row"><small>${fmtDateTime(msg.createdAt)}</small></div></article>`;
        }).join('')}
      </div>
      ${pendingAttachments}
      ${attachmentMenu}
      <form class="composer colorful-composer sticky-composer clean-composer" id="message-form">
        <button class="composer-icon" type="button" aria-label="Attachments" data-action="toggle-attachment-sheet">${icon('plus')}</button>
        <input id="message-input" placeholder="Type a message" />
        <button class="composer-send" type="submit">Send</button>
      </form>
    </div>` : `<div class="panel empty">No conversation selected.</div>`;
  return `<section class="inbox-layout modern-inbox-layout ${mobileOpen ? 'thread-full-open' : ''}">${listHtml}${threadHtml}</section>`;
}

function renderClients() {
  const total = state.clients.length;
  const withEmail = state.clients.filter(c => c.email).length;
  const withPhone = state.clients.filter(c => c.phone).length;
  const withAddress = state.clients.filter(c => c.address).length;
  return `
    <section class="page-stack v210-section-stack v224-directory-page clients-page">
      <section class="panel v210-clients-panel v224-directory-panel">
        <div class="v224-directory-hero">
          <div class="v224-directory-copy">
            <div class="eyebrow">Client directory</div>
            <h3>Clients</h3>
            <p>Cleaner cards, easier search, and reliable spreadsheet imports for admin.</p>
          </div>
          <div class="v224-directory-actions">
            <button class="btn btn-secondary v224-action-btn" data-action="import-clients">Import clients</button>
            <button class="btn btn-primary v224-action-btn primary" data-action="open-client-modal">Add client</button>
          </div>
        </div>

        <div class="v224-directory-stats">
          <article class="v224-mini-stat"><strong>${total}</strong><span>Total</span></article>
          <article class="v224-mini-stat"><strong>${withPhone}</strong><span>Phone</span></article>
          <article class="v224-mini-stat"><strong>${withEmail}</strong><span>Email</span></article>
          <article class="v224-mini-stat"><strong>${withAddress}</strong><span>Address</span></article>
        </div>

        <div class="v224-directory-search-row">
          <input id="client-search" class="search-input v210-search-input v224-search-input" placeholder="Search client name, suburb, phone or email" />
          <small>Supported import: Excel, CSV, TSV, ODS, or text export with headers.</small>
        </div>

        <div class="v224-client-grid">
          ${state.clients.map(c => `
            <article class="v224-client-card modern-client-card">
              <div class="v224-card-top">
                <span class="v224-avatar v210-client-avatar">${initials(c.name)}</span>
                <div class="v224-card-copy">
                  <strong>${esc(c.name)}</strong>
                  <p>${esc(c.address || 'No address added')}</p>
                </div>
                <button class="v224-inline-link" data-action="edit-client" data-client-id="${c.id}">Edit</button>
              </div>
              <div class="v224-client-meta">
                <span><label>Phone</label><strong>${esc(c.phone || 'Not added')}</strong></span>
                <span><label>Email</label><strong>${esc(c.email || 'Not added')}</strong></span>
              </div>
              <div class="v224-notes-row">
                <label>Notes</label>
                <p>${esc(c.notes || 'No notes added yet.')}</p>
              </div>
            </article>`).join('')}
        </div>
      </section>
    </section>
  `;
}

function renderTeam() {
  const people = state.users.filter(u => u.status === 'active');
  const admins = people.filter(u => u.role === 'admin');
  const employees = people.filter(u => u.role === 'employee');
  const archived = state.users.filter(u => u.status === 'archived');

  const personCard = (u) => `
    <article class="v224-team-card ${u.role === 'admin' ? 'admin' : 'employee'}">
      <div class="v224-card-top">
        <span class="v224-avatar v210-team-avatar">${initials(u.name)}</span>
        <div class="v224-card-copy">
          <strong>${esc(u.name)}</strong>
          <p>${esc(u.title || (u.role === 'admin' ? 'Admin' : 'Employee'))}</p>
        </div>
        <span class="v224-role-tag ${u.role}">${u.role === 'admin' ? 'Admin' : 'Employee'}</span>
      </div>
      <div class="v224-team-meta">
        <span><label>Email</label><strong>${esc(u.email || 'Not added')}</strong></span>
        <span><label>Phone</label><strong>${esc(u.phone || 'Not added')}</strong></span>
      </div>
      <div class="v224-team-action-row">
        <button class="v224-inline-link" data-action="edit-user" data-user-id="${u.id}">Edit</button>
        ${u.id !== 'u1' ? `<button class="v224-inline-link" data-action="toggle-user-admin" data-user-id="${u.id}">${u.role === 'admin' ? 'Set as employee' : 'Make admin'}</button>` : ''}
        ${u.role === 'employee' ? `<button class="v224-inline-link danger" data-action="archive-user" data-user-id="${u.id}">Archive</button>` : ''}
      </div>
    </article>`;

  return `
    <section class="page-stack v210-section-stack v224-directory-page team-page">
      <section class="panel v210-team-panel v224-directory-panel">
        <div class="v224-directory-hero">
          <div class="v224-directory-copy">
            <div class="eyebrow">Team management</div>
            <h3>Team</h3>
            <p>Cleaner people cards, smaller actions, and easy import for employee lists from spreadsheets or text exports.</p>
          </div>
          <div class="v224-directory-actions">
            <button class="btn btn-secondary v224-action-btn" data-action="import-team">Import team</button>
            <button class="btn btn-primary v224-action-btn primary" data-action="open-user-modal">Add employee</button>
          </div>
        </div>

        <div class="v224-directory-stats">
          <article class="v224-mini-stat"><strong>${employees.length}</strong><span>Employees</span></article>
          <article class="v224-mini-stat"><strong>${admins.length}</strong><span>Admins</span></article>
          <article class="v224-mini-stat"><strong>${archived.length}</strong><span>Archived</span></article>
          <article class="v224-mini-stat"><strong>${people.length}</strong><span>Active</span></article>
        </div>

        <div class="v224-directory-search-row">
          <input id="team-search" class="search-input v210-search-input v224-search-input" placeholder="Search employee name, email, phone or title" />
          <small>Supported import: Excel, CSV, TSV, or text export with headers like name, email, phone, role.</small>
        </div>

        <div class="v224-team-groups">
          <section class="v224-group-panel">
            <div class="v224-group-head"><h4>Admins</h4><span>${admins.length}</span></div>
            <div class="v224-team-grid">${admins.map(personCard).join('') || '<div class="empty">No admins.</div>'}</div>
          </section>
          <section class="v224-group-panel">
            <div class="v224-group-head"><h4>Employees</h4><span>${employees.length}</span></div>
            <div class="v224-team-grid">${employees.map(personCard).join('') || '<div class="empty">No employees.</div>'}</div>
          </section>
          <section class="v224-group-panel archived">
            <div class="v224-group-head"><h4>Archived</h4><span>${archived.length}</span></div>
            <div class="v224-team-grid">${archived.map(u => `
              <article class="v224-team-card archived">
                <div class="v224-card-top">
                  <span class="v224-avatar v210-team-avatar">${initials(u.name)}</span>
                  <div class="v224-card-copy">
                    <strong>${esc(u.name)}</strong>
                    <p>${esc(u.title || 'Archived')}</p>
                  </div>
                  <button class="v224-inline-link" data-action="restore-user" data-user-id="${u.id}">Restore</button>
                </div>
                <div class="v224-team-meta">
                  <span><label>Email</label><strong>${esc(u.email || 'Not added')}</strong></span>
                  <span><label>Phone</label><strong>${esc(u.phone || 'Not added')}</strong></span>
                </div>
              </article>`).join('') || '<div class="empty">No archived users.</div>'}
            </div>
          </section>
        </div>
      </section>
    </section>
  `;
}

function renderDocs() {
  const user = currentUser();
  const docUsers = user.role === 'admin' ? state.users.filter(u=>u.status==='active') : [user];
  const visibleDocs = user.role === 'admin' ? state.documents : state.documents.filter(d=>d.userId===user.id);
  const grouped = docUsers
    .map(person => ({ person, docs: visibleDocs.filter(d => d.userId === person.id).sort((a,b)=>String(b.uploadedAt||'').localeCompare(String(a.uploadedAt||''))) }))
    .filter(group => user.role === 'admin' || group.docs.length || group.person.id === user.id);

  return `
    <section class="page-stack v228-docs-page">
      <section class="panel v228-docs-shell">
        <div class="v228-docs-hero">
          <div class="v228-docs-copy">
            <div class="eyebrow">${user.role === 'admin' ? 'Document centre' : 'My documents'}</div>
            <h3>${user.role === 'admin' ? 'Documents' : 'Your records'}</h3>
            <p>${user.role === 'admin' ? 'Store employee records, licences, inductions and compliance files in a cleaner folder view.' : 'Upload and manage your own records in a simpler, tidier layout.'}</p>
          </div>
          <div class="v228-docs-stats">
            <article><strong>${visibleDocs.length}</strong><span>${user.role === 'admin' ? 'Total files' : 'My files'}</span></article>
            <article><strong>${grouped.length}</strong><span>${user.role === 'admin' ? 'Folders' : 'Categories'}</span></article>
          </div>
        </div>

        <section class="v228-docs-upload-card">
          <div class="v228-docs-card-head">
            <div>
              <h4>${user.role === 'admin' ? 'Add employee document' : 'Upload document'}</h4>
              <p>${user.role === 'admin' ? 'Choose a team member, set the file details, and save it neatly.' : 'Add a file with a title, category, and note.'}</p>
            </div>
          </div>
          <form id="doc-form" class="stack-form v228-docs-form">
            ${user.role === 'admin'
              ? `<label>Employee<select name="userId">${docUsers.map(u=>`<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>`
              : `<input type="hidden" name="userId" value="${user.id}">`}
            <div class="v228-docs-form-grid">
              <label>Title<input name="title" placeholder="Document title"></label>
              <label>Category<input name="type" placeholder="Contract, licence, police check"></label>
              <label class="full">Note<textarea name="note" placeholder="Optional note"></textarea></label>
              <label class="v228-file-field full">File<input name="file" id="doc-file-input" type="file" required></label>
            </div>
            <div class="form-actions end v228-docs-actions">
              <button class="btn btn-primary v228-docs-submit" type="submit">Save document</button>
            </div>
          </form>
        </section>

        <div class="v228-docs-folders">
          ${grouped.map(group => `
            <section class="v228-folder-card">
              <div class="v228-folder-head">
                <div class="v228-folder-person">
                  <span class="v228-folder-avatar">${initials(group.person.name)}</span>
                  <div>
                    <strong>${esc(group.person.name)}</strong>
                    <span>${group.docs.length} document${group.docs.length === 1 ? '' : 's'}</span>
                  </div>
                </div>
              </div>
              <div class="v228-docs-list">
                ${group.docs.map(d => `
                  <article class="v228-doc-row">
                    <div class="v228-doc-row-main">
                      <strong>${esc(d.title || d.name)}</strong>
                      <p>${esc(d.type || 'Document')}${d.note ? ` · ${esc(d.note)}` : ''}</p>
                      <small>${fmtDateTime(d.uploadedAt)}</small>
                    </div>
                    <button class="v228-doc-link danger" data-action="delete-doc" data-doc-id="${d.id}">Delete</button>
                  </article>
                `).join('') || '<div class="empty">No documents in this folder yet.</div>'}
              </div>
            </section>
          `).join('')}
        </div>
      </section>
    </section>`;
}
function renderAlerts(user) {
  const alerts = alertsForUser(user);
  const unreadCount = unreadAlertsForUser(user).length;
  return `<section class="page-stack v233-alerts-page"><section class="panel"><div class="panel-head v233-alerts-head"><div><h3>Alerts</h3><p>Updates, approvals, and reminders.</p></div>${user.role !== 'admin' ? `<button class="btn btn-secondary" data-action="set-tab" data-tab="quickglance">Back to quick glance${unreadCount ? ` (${unreadCount})` : ''}</button>` : ''}</div><div class="list-simple v233-alerts-list">${alerts.map(a=>{ const isRead = isAlertReadByUser(user.id, a.id); return `<button type="button" id="alert-${a.id}" class="simple-row deep-link-alert-row v233-alert-row ${state.focusAlertId === a.id ? 'selected' : ''} ${isRead ? 'is-read' : 'is-unread'}" data-action="open-alert-item" data-alert-id="${a.id}"><div><strong>${esc(a.text)}</strong><span>${fmtDateTime(a.createdAt)}</span></div><em class="v233-alert-row-state ${isRead ? 'read' : 'unread'}">${isRead ? 'Read' : 'Unread'}</em></button>`; }).join('') || '<div class="empty">No alerts right now.</div>'}</div></section></section>`;
}
function renderAccount(user) {
  const canEditRole = user.role === 'admin';
  return `
    <section class="page-stack v210-section-stack v227-account-page">
      <section class="panel v227-account-shell">
        <div class="v227-account-hero">
          <div class="v227-account-hero-main">
            <div class="v227-account-avatar-wrap">
              <div class="avatar xl v227-account-avatar">${initials(user.name)}</div>
            </div>
            <div class="v227-account-copy">
              <div class="eyebrow">Account</div>
              <h3>${esc(user.name)}</h3>
              <p>${esc(user.title || (user.role === 'admin' ? 'Admin' : 'Employee'))}</p>
              <div class="v227-account-chips">
                <span class="v227-account-chip role">${user.role === 'admin' ? 'Admin access' : 'Employee access'}</span>
                <span class="v227-account-chip">${esc(user.email || 'No email')}</span>
              </div>
            </div>
          </div>
          <div class="v227-account-hero-note">
            <strong>Profile settings</strong>
            <span>Keep your contact details, sign-in info, and notes tidy in one place.</span>
          </div>
        </div>

        <form id="account-form" class="account-form v227-account-form">
          <section class="v227-account-grid">
            <article class="v227-account-card">
              <div class="v227-card-head">
                <h4>Profile details</h4>
                <p>Shown across the roster, chat, clock, and team views.</p>
              </div>
              <div class="v227-form-grid two">
                <label>Full name<input name="name" value="${esc(user.name)}" required></label>
                <label>Job title<input name="title" value="${esc(user.title||'')}"></label>
                <label>Email<input name="email" type="email" value="${esc(user.email||'')}" required></label>
                <label>Phone<input name="phone" value="${esc(user.phone||'')}" placeholder="04xx xxx xxx"></label>
                <label>Address<input name="address" value="${esc(user.address||'')}" placeholder="Suburb or address"></label>
                <label>Date of birth<input name="dateOfBirth" type="date" value="${esc(user.dateOfBirth||'')}"></label>
              </div>
            </article>

            <article class="v227-account-card">
              <div class="v227-card-head">
                <h4>Sign-in & notes</h4>
                <p>Update password, personal notes, and account details neatly.</p>
              </div>
              <div class="v227-form-grid two">
                <label>Create or change password<input name="password" type="password" placeholder="Leave blank to keep current password"></label>
                <label class="v227-role-field ${canEditRole ? '' : 'is-readonly'}">Access level
                  ${canEditRole
                    ? `<select name="role"><option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Admin</option><option value="employee" ${user.role !== 'admin' ? 'selected' : ''}>Employee</option></select>`
                    : `<input value="${user.role === 'admin' ? 'Admin' : 'Employee'}" readonly>`}
                </label>
                <label class="full">Basic info<textarea name="basicInfo" placeholder="Add helpful notes about this team member">${esc(user.basicInfo||'')}</textarea></label>
              </div>
              <div class="v227-account-note">
                Notifications are on by default in the app and browser permission is requested after sign-in where supported.
              </div>
            </article>
          </section>

          <div class="form-actions end v227-account-actions">
            <button class="btn btn-secondary v227-account-btn secondary" type="button" data-action="logout">Log out</button>
            <button class="btn btn-primary v227-account-btn primary" type="submit">Save profile</button>
          </div>
        </form>
      </section>
    </section>`;
}

function renderPage(user) {
  if (!canAccessTab(user, state.activeTab)) { state.activeTab = 'home'; saveState(); }
  switch (state.activeTab) {
    case 'home': return renderHome(user);
    case 'roster': return renderRoster(user);
    case 'inbox': return renderInbox(user);
    case 'clock': return renderClock(user);
    case 'clients': return renderClients();
    case 'team': return renderTeam();
    case 'docs': return renderDocs();
    case 'quickglance': return renderQuickGlance(user);
    case 'alerts': return renderAlerts(user);
    case 'account': return renderAccount(user);
    default: return renderHome(user);
  }
}

function renderShiftModal(existing = null) {
  const shift = existing || { clientId:'', customClient:'', date: state.rosterDate || todayISO(), start:'09:00', end:'13:00', location:'', notes:'', employeeIds:[], theme:'sage', status:'Published' };
  const selectedStaff = shift.employeeIds || [];
  const selectedNames = selectedStaff.map(id => userById(id)?.name).filter(Boolean);
  const selectedClient = clientById(shift.clientId);
  const selectedClientName = selectedClient?.name || '';
  const selectedTheme = shiftThemeOption(shift.theme);
  return `
    <div class="modal-overlay show" id="modal-overlay">
      <div class="modal-sheet large shift-modal-sheet refined-shift-modal v196-ref-shift-modal">
        <div class="modal-head shift-modal-head v196-shift-head">
          <div class="v196-shift-head-copy">
            <div class="eyebrow">Roster</div>
            <h3>${existing ? 'Edit shift' : 'Add shift'}</h3>
            <p>Compact shift editor with cleaner design, smaller inputs and faster mobile entry.</p>
          </div>
          <button type="button" class="btn btn-secondary v196-close-btn" data-action="close-modal">Close</button>
        </div>
        <form id="shift-form" class="modal-body stack-form shift-form-grid v196-shift-form" data-shift-id="${existing?.id || ''}">
          <input type="hidden" name="customClient" value="${esc(shift.customClient || '')}">

          <section class="v196-section v196-top-section">
            <div class="v196-top-layout">
              <div class="v196-left-stack">
                <div class="v196-field-wrap v196-client-wrap">
                  <label class="v196-label staff-select-label" for="client-search-combo">Client</label>
                  <div class="staff-combo-shell client-combo-shell v196-input-shell v196-plain-combo-shell" id="client-combo-shell" aria-expanded="false">
                    <input id="client-search-combo" class="search-input staff-search-input staff-combo-input client-combo-input" placeholder="Search client name" value="${esc(selectedClientName)}" autocomplete="off" autocapitalize="off" spellcheck="false" />
                    <button type="button" class="staff-combo-toggle v196-shell-toggle" id="client-input-trigger" aria-label="Choose client" aria-expanded="false">
                      <span class="staff-chevron" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                    </button>
                  </div>
                  <button type="button" class="v196-mini-btn" data-action="open-client-modal">+ Add new client</button>
                  <div class="staff-dropdown-panel floating-staff-dropdown client-dropdown-panel v196-dropdown-panel v196-client-dropdown" id="client-dropdown-panel" hidden>
                    <div class="check-grid compact-check-grid staff-results-grid client-results-grid" id="client-check-grid">
                      ${state.clients.map(c=>`<label class="check-card compact-check-card client-check-card" data-name="${esc(c.name.toLowerCase())}"><input type="radio" name="clientId" value="${c.id}" ${shift.clientId===c.id?'checked':''}><span><strong>${esc(c.name)}</strong><small>${esc(c.address || c.notes || 'Client')}</small></span></label>`).join('')}
                    </div>
                    <div class="staff-dropdown-actions client-dropdown-actions v196-dropdown-actions"><button class="tiny-btn" type="button" id="cancel-client-picker">Cancel</button><button class="tiny-btn primary" type="button" id="done-client-picker">Done</button></div>
                  </div>
                </div>

                <div class="v196-field-wrap v196-staff-inline-wrap">
                  <label class="v196-label staff-select-label" for="staff-search">Employees</label>
                  <div class="staff-combo-shell v196-input-shell v196-search-combo-shell" id="staff-combo-shell" aria-expanded="false">
                    <span class="v196-leading-icon" aria-hidden="true">${icon('search')}</span>
                    <input id="staff-search" class="search-input staff-search-input staff-combo-input" placeholder="Search employee name" value="${esc(selectedNames.join(', '))}" autocomplete="off" autocapitalize="off" spellcheck="false" />
                    <button type="button" class="staff-combo-toggle v196-shell-toggle" id="staff-input-trigger" aria-label="Choose employees" aria-expanded="false">
                      <span class="staff-chevron" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                    </button>
                  </div>
                  <div class="staff-dropdown-panel floating-staff-dropdown v196-dropdown-panel v196-staff-dropdown" id="staff-dropdown-panel" hidden>
                    <div class="v196-staff-panel-topbar">
                      <div>
                        <div class="v196-dropdown-title">Employees</div>
                        <p>Select one or more employees for this shift.</p>
                      </div>
                      <button type="button" class="v196-panel-close" id="close-staff-picker" aria-label="Close employee picker">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>
                      </button>
                    </div>
                    <div class="v196-staff-panel-head">
                      <input id="staff-panel-search" class="search-input staff-search-input v196-panel-search" placeholder="Search employee name" value="" autocomplete="off" autocapitalize="off" spellcheck="false" />
                    </div>
                    <div class="check-grid compact-check-grid staff-results-grid" id="staff-check-grid">
                      ${state.users.filter(u=>u.status==='active'&&u.role==='employee').map(u=>`<label class="check-card compact-check-card" data-name="${esc(u.name.toLowerCase())}"><input type="checkbox" name="employeeIds" value="${u.id}" ${selectedStaff.includes(u.id)?'checked':''}><span><strong>${esc(u.name)}</strong><small>${esc(u.title)}</small></span></label>`).join('')}
                    </div>
                    <div class="staff-dropdown-actions v196-dropdown-actions"><button class="tiny-btn" type="button" id="cancel-staff-picker">Cancel</button><button class="tiny-btn primary" type="button" id="done-staff-picker">Done</button></div>
                  </div>
                </div>
              </div>

              <div class="v196-field-wrap v196-colour-wrap">
                <label class="v196-label" for="theme-input-trigger">Colour</label>
                <div class="v212-colour-shell" id="theme-combo-shell" aria-expanded="${state.previewThemeOpen ? 'true' : 'false'}">
                  <button type="button" class="v212-colour-trigger" id="theme-input-trigger" aria-label="Choose shift colour" aria-expanded="${state.previewThemeOpen ? 'true' : 'false'}">
                    <span class="v212-colour-trigger-swatch-wrap"><span class="v212-colour-trigger-swatch" id="theme-trigger-dot" style="background:${selectedTheme.accent}"></span></span>
                    <span class="v212-colour-trigger-chevron" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                    <span class="sr-only" id="theme-trigger-label">${esc(selectedTheme.label)}</span>
                  </button>
                  <div class="v212-colour-dropdown" id="theme-dropdown-panel" ${state.previewThemeOpen ? '' : 'hidden'}>
                    <div class="v212-colour-grid" id="theme-check-grid">
                      ${SHIFT_THEME_OPTIONS.map(option => `
                        <label class="v212-colour-option ${shift.theme === option.key ? 'active' : ''}" style="--theme-accent:${option.accent}" title="${esc(option.label)}">
                          <input type="radio" name="theme" value="${option.key}" ${shift.theme === option.key ? 'checked' : ''}>
                          <span class="v212-colour-swatch" aria-hidden="true"><span class="v212-colour-check">✓</span></span>
                          <span class="sr-only">${esc(option.label)}</span>
                        </label>
                      `).join('')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section class="v196-section v196-date-section">
            <label class="v196-label">Date</label>
            <label class="picker-card date-picker-card v196-picker-card v196-date-card">
              <div class="picker-shell">
                <div class="picker-visual"><strong data-display-for="date">${fmtUsDateDisplay(shift.date)}</strong><span class="picker-icon">${icon('calendar')}</span></div>
                <input class="native-picker-input native-date-input" name="date" type="date" value="${shift.date}" aria-label="Date">
              </div>
            </label>
          </section>

          <section class="v196-section v196-location-section">
            <label class="v196-label">Location</label>
            <label class="v196-text-card v196-address-card">
              <input list="address-book" name="location" value="${esc(shift.location||'')}" placeholder="Enter address or suburb">
            </label>
          </section>

          <section class="v196-section v196-time-section">
            <div class="v196-time-head">
              <label class="v196-time-title">Shift time</label>
              <small class="v196-time-duration" id="shift-hours-display">${fmtDuration(minsBetween(shift.start, shift.end))}</small>
            </div>
            <div class="shift-time-grid compact-native-time-grid v196-time-grid">
              <label class="time-input-card picker-time-card v196-picker-card v196-time-card">
                <div class="picker-shell">
                  <div class="picker-visual"><strong data-display-for="start">${fmtTimeDisplay(shift.start)}</strong><span class="picker-icon">${icon('clock')}</span></div>
                  <input class="native-picker-input native-time-input" name="start" type="time" step="900" value="${shift.start}" aria-label="Start time">
                </div>
              </label>
              <div class="v196-time-arrow" aria-hidden="true">→</div>
              <label class="time-input-card picker-time-card v196-picker-card v196-time-card">
                <div class="picker-shell">
                  <div class="picker-visual"><strong data-display-for="end">${fmtTimeDisplay(shift.end)}</strong><span class="picker-icon">${icon('clock')}</span></div>
                  <input class="native-picker-input native-time-input" name="end" type="time" step="900" value="${shift.end}" aria-label="End time">
                </div>
              </label>
            </div>
          </section>


          <section class="v196-section v196-notes-section">
            <label class="v196-label">Notes</label>
            <label class="shift-notes-label v196-notes-card"><textarea name="notes" placeholder="Site notes, access info, keys, contact details">${esc(shift.notes||'')}</textarea></label>
          </section>

          <div class="form-actions end compact-shift-actions v196-action-row">
            <button type="button" class="btn btn-secondary shift-cancel-btn v196-action-btn v196-cancel-btn" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary shift-save-btn v196-action-btn v196-save-btn" type="submit">Save shift</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderShiftDetailsModal(user, shift) {
  return `
    <div class="modal-overlay show" id="modal-overlay">
      <div class="modal-sheet">
        <div class="modal-head ${isDesktopAdminRosterView() ? 'v187-roster-modal-head' : ''}"><div class="v187-modal-head-left">${isDesktopAdminRosterView() ? '<button type=\"button\" class=\"btn btn-secondary v187-modal-back\" data-action=\"close-modal\">← Back</button>' : ''}<div><div class="eyebrow">Shift details</div><h3>${esc(clientNameForShift(shift))}</h3></div></div><button type="button" class="btn btn-secondary" data-action="close-modal">Close</button></div>
        <div class="modal-body details-list">
          <div class="detail-row"><small>Client</small><strong>${esc(clientNameForShift(shift))}</strong></div>
          <div class="detail-row"><small>Time</small><strong>${fmtDate(shift.date)} · ${fmtTime(shift.start)}–${fmtTime(shift.end)}</strong></div>
          <button class="detail-row button-row" data-action="open-directions" data-address="${esc(shift.location)}"><span><small>Address</small><strong>${esc(shift.location)}</strong></span><span class="detail-icon">${icon('directions')}</span></button>
          <div class="detail-row"><small>Location</small><strong>${esc(shift.location.split(',')[0])}</strong></div>
          <div class="detail-row"><small>Notes</small><strong>${esc(shift.notes || 'No notes')}</strong></div>
          <div class="form-actions end">
            ${user.role === 'employee' ? `<button class="btn btn-secondary" data-action="open-directions" data-address="${esc(shift.location)}">Directions</button><button class="btn btn-primary" data-action="start-shift" data-shift-id="${shift.id}">Start shift</button>` : `<button class="btn btn-primary" data-action="edit-shift" data-shift-id="${shift.id}">Edit shift</button>`}
          </div>
        </div>
      </div>
    </div>`;
}
function renderClientModal(client = null) {
  const title = client ? 'Edit client' : 'Add client';
  const subcopy = client ? 'Update client details with a cleaner layout that feels polished on desktop and mobile.' : 'Create a new client with a cleaner layout that feels polished on desktop and mobile.';
  return `
    <div class="modal-overlay show">
      <div class="modal-sheet client-modal-sheet">
        <div class="modal-head client-modal-head">
          <div class="client-modal-head-copy">
            <div class="eyebrow">Clients</div>
            <h3>${title}</h3>
            <p>${subcopy}</p>
          </div>
          <button type="button" class="btn btn-secondary client-close-btn" data-action="close-modal">Close</button>
        </div>
        <form id="client-form" class="modal-body stack-form client-modal-body" data-client-id="${client?.id || ''}">
          <section class="client-form-card client-form-grid">
            <label class="client-field client-name-field"><span>Client name</span><input name="name" value="${esc(client?.name || '')}" placeholder="Enter client name" required></label>
            <label class="client-field client-phone-field"><span>Phone</span><input name="phone" inputmode="tel" value="${esc(client?.phone || '')}" placeholder="04xx xxx xxx"></label>
            <label class="client-field client-email-field"><span>Email</span><input name="email" type="email" value="${esc(client?.email || '')}" placeholder="name@example.com"></label>
            <label class="client-field client-address-field"><span>Address</span><input list="address-book" name="address" value="${esc(client?.address || '')}" placeholder="Start typing address"></label>
            <label class="client-field client-notes-field"><span>Notes</span><textarea name="notes" placeholder="Access details, service notes, preferences...">${esc(client?.notes || '')}</textarea></label>
          </section>
          <div class="form-actions end client-form-actions">
            <button type="button" class="btn btn-secondary client-cancel-btn" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary client-save-btn" type="submit">Save client</button>
          </div>
        </form>
      </div>
    </div>`;
}
function renderUserModal(user = null) {
  return `
    <div class="modal-overlay show"><div class="modal-sheet"><div class="modal-head"><div><div class="eyebrow">Team</div><h3>${user ? 'Edit user' : 'Add user'}</h3></div><button type="button" class="btn btn-secondary" data-action="close-modal">Close</button></div>
    <form id="user-form" class="modal-body stack-form" data-user-id="${user?.id || ''}">
      <div class="form-grid two">
        <label>Full name<input name="name" value="${esc(user?.name || '')}" required></label>
        <label>Title<input name="title" value="${esc(user?.title || '')}"></label>
        <label>Email<input name="email" type="email" value="${esc(user?.email || '')}" required></label>
        <label>Phone<input name="phone" value="${esc(user?.phone || '')}"></label>
        <label>Role<select name="role"><option value="employee" ${user?.role==='employee'?'selected':''}>Employee</option><option value="admin" ${user?.role==='admin'?'selected':''}>Admin</option></select></label>
        <label>Password<input name="password" type="password" placeholder="${user ? 'Leave blank to keep current password' : 'Set password'}"></label>
      </div>
      <div class="form-actions end"><button type="button" class="btn btn-secondary" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save user</button></div>
    </form></div></div>`;
}
function renderManualRequestModal(user) {
  const prefill = state.modal?.data?.prefill || {};
  const editRequestId = state.modal?.data?.editRequestId || '';
  const options = shiftsForUser(user.id).map(s => `<option value="${s.id}" ${prefill.relatedShiftId === s.id ? 'selected' : ''}>${esc(clientNameForShift(s))} · ${fmtDate(s.date)} · ${fmtTime(s.start)}–${fmtTime(s.end)}</option>`).join('');
  const startValue = prefill.start || prefill.shiftStart || '09:00';
  const endValue = prefill.end || prefill.shiftEnd || '13:00';
  return `
    <div class="modal-overlay show"><div class="modal-sheet"><div class="modal-head"><div><div class="eyebrow">Time entry</div><h3>${editRequestId ? 'Edit timesheet entry' : 'Missed or corrected time entry'}</h3></div><button type="button" class="btn btn-secondary" data-action="close-modal">Close</button></div>
      <form id="manual-form" class="modal-body stack-form" data-edit-request-id="${editRequestId}">
        <div class="form-grid two">
          <label>Date<input name="date" type="date" value="${prefill.date || state.rosterDate}"></label>
          <label>Related shift<select name="relatedShiftId"><option value="">Choose shift</option>${options}</select></label>
          <label>Clock-in time<select name="start">${TIME_OPTIONS.map(t=>`<option value="${t}" ${startValue === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
          <label>Clock-out time<select name="end">${TIME_OPTIONS.map(t=>`<option value="${t}" ${endValue === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
        </div>
        <label>Custom related name<input name="relatedName" placeholder="New client or custom shift name" value="${esc(prefill.relatedName || prefill.clientName || '')}"></label>
        <label>Location<input list="address-book" name="location" placeholder="Shift address" value="${esc(prefill.location || '')}"></label>
        <label>Shift notes<textarea name="notes" placeholder="Add the reason, missed clock details, extra time, or correction notes for admin approval.">${esc(prefill.notes || '')}</textarea></label>
        <div class="form-actions end"><button type="button" class="btn btn-secondary" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">${editRequestId ? 'Update and send' : 'Send for approval'}</button></div>
      </form>
    </div>`;
}

function adminTimesheetPrefill(entryType, entryId) {
  if (entryType === 'approved') {
    const record = state.clockRecords.find(r => r.id === entryId);
    if (!record) return null;
    const shift = record.shiftId ? shiftById(record.shiftId) : null;
    return {
      userId: record.userId,
      date: record.date,
      relatedShiftId: record.shiftId || '',
      relatedName: shift ? clientNameForShift(shift) : (record.clientName || clientById(record.clientId)?.name || 'Shift'),
      location: record.location || shift?.location || '',
      start: timeSlice(record.clockIn),
      end: timeSlice(record.clockOut),
      notes: record.notes || '',
      statusLabel: 'Approved entry'
    };
  }
  if (entryType === 'pending-clock') {
    const record = (state.clockApprovals || []).find(r => r.id === entryId);
    if (!record) return null;
    const shift = record.shiftId ? shiftById(record.shiftId) : null;
    return {
      userId: record.userId,
      date: record.date,
      relatedShiftId: record.shiftId || '',
      relatedName: record.clientName || (shift ? clientNameForShift(shift) : clientById(record.clientId)?.name || 'Clock entry'),
      location: record.location || shift?.location || '',
      start: timeSlice(record.clockIn),
      end: timeSlice(record.clockOut),
      notes: record.notes || '',
      statusLabel: 'Pending approval'
    };
  }
  if (entryType === 'pending-manual') {
    const request = state.manualRequests.find(r => r.id === entryId);
    if (!request) return null;
    const shift = request.relatedShiftId ? shiftById(request.relatedShiftId) : null;
    return {
      userId: request.userId,
      date: request.date,
      relatedShiftId: request.relatedShiftId || '',
      relatedName: request.relatedName || (shift ? clientNameForShift(shift) : 'Manual entry'),
      location: request.location || shift?.location || '',
      start: request.start,
      end: request.end,
      notes: request.notes || '',
      statusLabel: 'Correction sent'
    };
  }
  return null;
}

function openAdminTimesheetEntry(entryType, entryId) {
  const prefill = adminTimesheetPrefill(entryType, entryId);
  if (!prefill) return;
  openModal('admin-timesheet-edit', { entryType, entryId, prefill });
}

function renderAdminTimesheetEditModal(user) {
  const prefill = state.modal?.data?.prefill || {};
  const entryType = state.modal?.data?.entryType || '';
  const entryId = state.modal?.data?.entryId || '';
  const targetUser = userById(prefill.userId || '') || { name: 'Employee' };
  const targetUserId = prefill.userId || user.id;
  const options = shiftsForUser(targetUserId).map(s => `<option value="${s.id}" ${prefill.relatedShiftId === s.id ? 'selected' : ''}>${esc(clientNameForShift(s))} · ${fmtDate(s.date)} · ${fmtTime(s.start)}–${fmtTime(s.end)}</option>`).join('');
  const startValue = prefill.start || '09:00';
  const endValue = prefill.end || '13:00';
  return `
    <div class="modal-overlay show"><div class="modal-sheet large v222-admin-timesheet-modal v225-admin-timesheet-modal"><div class="modal-head v225-admin-timesheet-head"><div><div class="eyebrow">Admin timesheet</div><h3>Edit ${esc(targetUser.name)} entry</h3><p>Open the exact job, correct the hours, and save the clean entry straight away.</p></div><button type="button" class="btn btn-secondary" data-action="close-modal">Close</button></div>
      <form id="admin-timesheet-form" class="modal-body stack-form v222-admin-timesheet-form v225-admin-timesheet-form" data-entry-type="${entryType}" data-entry-id="${entryId}">
        <div class="v222-admin-timesheet-user-chip v225-admin-timesheet-user-chip">${esc(targetUser.name)} · ${esc(prefill.statusLabel || 'Timesheet entry')}</div>
        <div class="form-grid two v225-admin-timesheet-grid">
          <label>Date<input name="date" type="date" value="${prefill.date || state.rosterDate}"></label>
          <label>Related shift<select name="relatedShiftId"><option value="">Choose shift</option>${options}</select></label>
          <label>Clock-in time<select name="start">${TIME_OPTIONS.map(t=>`<option value="${t}" ${startValue === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
          <label>Clock-out time<select name="end">${TIME_OPTIONS.map(t=>`<option value="${t}" ${endValue === t ? 'selected' : ''}>${fmtTime(t)}</option>`).join('')}</select></label>
        </div>
        <label>Job / client name<input name="relatedName" placeholder="Client or shift name" value="${esc(prefill.relatedName || '')}"></label>
        <label>Location<input list="address-book" name="location" placeholder="Shift address" value="${esc(prefill.location || '')}"></label>
        <label>Notes<textarea name="notes" placeholder="Add a note for the change if needed.">${esc(prefill.notes || '')}</textarea></label>
        <div class="form-actions end v225-admin-timesheet-actions"><button type="button" class="btn btn-secondary" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save changes</button></div>
      </form>
    </div>`;
}

function renderModal(user) {
  if (!state.modal) return '';
  if (state.modal.type === 'shift') return renderShiftModal(state.modal.data.shift || null);
  if (state.modal.type === 'shift-details') return renderShiftDetailsModal(user, state.modal.data.shift);
  if (state.modal.type === 'client') return renderClientModal(state.modal.data.client || null);
  if (state.modal.type === 'user') return renderUserModal(state.modal.data.user || null);
  if (state.modal.type === 'manual') return renderManualRequestModal(user);
  if (state.modal.type === 'admin-timesheet-edit') return renderAdminTimesheetEditModal(user);
  return '';
}

function render() {
  const user = currentUser();
  if (!user) {
    app.innerHTML = renderLogin();
    return;
  }
  app.innerHTML = `${topShell(user, renderPage(user))}<datalist id="address-book">${[...new Set([...ADDRESS_BOOK, ...state.clients.map(c=>c.address).filter(Boolean), ...state.shifts.map(s=>s.location).filter(Boolean)])].map(a=>`<option value="${esc(a)}"></option>`).join('')}</datalist>${state.uiMessage && !state.modal && !state.showMoreMenu && !(state.activeTab === 'inbox' && state.mobileThreadOpen) ? `<div class="toast">${esc(state.uiMessage)}</div>` : ''}`;
  requestAnimationFrame(() => {
    wireInteractiveHelpers();
    if (state.postRenderScrollTarget && typeof document.getElementById === 'function') {
      const targetId = state.postRenderScrollTarget;
      state.postRenderScrollTarget = null;
      const node = document.getElementById(targetId);
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (!PREVIEW_MODE) saveState();
    }
  });
}

function openAlertItem(alertId = '') {
  const user = currentUser();
  if (user && alertId) markAlertRead(alertId, user.id, { save: false });
  state.activeTab = 'alerts';
  state.showMoreMenu = false;
  state.showAdminAlertTray = false;
  state.showChatStarter = false;
  state.showAttachmentSheet = false;
  state.composerAttachments = [];
  state.mobileThreadOpen = false;
  state.focusAlertId = alertId || '';
  state.focusMessageId = '';
  state.postRenderScrollTarget = alertId ? `alert-${alertId}` : null;
  saveState();
  render();
}

function openGlanceAlert(itemType, itemId, threadId = '') {
  state.showMoreMenu = false;
  state.showAdminAlertTray = false;
  state.showChatStarter = false;
  state.showAttachmentSheet = false;
  state.composerAttachments = [];
  if (itemType === 'mention' && threadId) {
    state.activeTab = 'inbox';
    state.selectedThreadId = threadId;
    state.mobileThreadOpen = true;
    state.focusMessageId = itemId || '';
    state.focusAlertId = '';
    state.postRenderScrollTarget = itemId ? `message-${itemId}` : null;
    saveState();
    render();
    return;
  }
  openAlertItem(itemId || '');
}

function setTab(tab) { const user = currentUser(); if (user && !canAccessTab(user, tab)) { setMessage('Only admin can open that section.'); return; } const previousTab = state.activeTab; state.activeTab = tab; if (tab !== 'clock') state.clockView = 'main'; state.showAdminAlertTray = false; state.showMoreMenu = false; state.showChatStarter = false; state.showAttachmentSheet = false; state.composerAttachments = []; state.focusAlertId = ''; state.focusMessageId = ''; state.postRenderScrollTarget = null; if (tab !== 'inbox') state.mobileThreadOpen = false; if (tab === 'home') { state.rosterDate = todayISO(); state.rosterWeekAnchor = todayISO(); } if (tab === 'roster' && previousTab !== 'roster') { state.rosterDate = todayISO(); state.rosterWeekAnchor = todayISO(); } saveState(); render(); }
function moveRoster(days) { const anchor = rosterWeekBase(); const currentWeekStart = startOfWeek(anchor); const dayOffset = Math.max(0, isoDayDiff(state.rosterDate, currentWeekStart)); const nextWeekStart = addDays(currentWeekStart, days); state.rosterWeekAnchor = nextWeekStart; state.rosterDate = addDays(nextWeekStart, Math.min(dayOffset, 6)); saveState(); render(); }
function openDirections(address) { if (address) window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`, '_blank'); }
function openThread(threadId) { state.selectedThreadId = threadId; state.mobileThreadOpen = true; state.showChatStarter = false; state.showAttachmentSheet = false; saveState(); render(); }

function submitLogin(form) {
  const identifier = form.querySelector('#login-identifier')?.value || '';
  const password = form.querySelector('#login-password')?.value || '';
  if (!login(identifier, password)) {
    setMessage('Incorrect email or phone number, or password.');
    return false;
  }
  render();
  return true;
}
function startShift(shiftId) {
  const user = currentUser();
  const shift = shiftById(shiftId);
  if (!user || !shift) return false;
  const active = activeClock(user.id);
  if (active && active.shiftId !== shift.id) { setMessage('Clock out of the current shift first.'); return false; }
  if (!active) {
    const now = new Date();
    state.clockRecords.unshift({ id: uid('clock'), userId: user.id, shiftId: shift.id, clientId: shift.clientId, date: shift.date, clockIn: now.toISOString(), clockOut: null, location: shift.location, source: 'roster' });
    state.alerts.unshift({ id: uid('alert'), role: 'admin', text: `${user.name} clocked in for ${clientNameForShift(shift)}.`, createdAt: now.toISOString() });
  }
  state.activeTab = 'clock';
  state.showMoreMenu = false;
  saveState();
  render();
  return true;
}
function clockOut() {
  const user = currentUser();
  const active = activeClock(user.id);
  if (!active) return;
  const finishedAt = new Date().toISOString();
  const shift = active.shiftId ? shiftById(active.shiftId) : null;
  state.clockSubmissionDraft = {
    id: uid('draft'),
    userId: active.userId,
    shiftId: active.shiftId || null,
    clientId: active.clientId || null,
    clientName: shift ? clientNameForShift(shift) : (clientById(active.clientId)?.name || 'Shift'),
    date: active.date,
    clockIn: active.clockIn,
    clockOut: finishedAt,
    location: active.location || shift?.location || '',
    kilometers: '',
    notes: '',
    submittedAt: finishedAt,
    source: 'clock-draft'
  };
  state.clockRecords = state.clockRecords.filter(r => r.id !== active.id);
  state.clockView = 'submit-review';
  state.showClockSubmissionDetails = true;
  saveState();
  render();
  setMessage('Shift ended. Review the details before sending it to admin.');
}
function approveClockApproval(id) {
  const approval = (state.clockApprovals || []).find(r => r.id === id);
  if (!approval) return;
  approval.status = 'approved';
  state.clockRecords.unshift({
    id: uid('clock'),
    userId: approval.userId,
    shiftId: approval.shiftId || null,
    clientId: approval.clientId || null,
    date: approval.date,
    clockIn: approval.clockIn,
    clockOut: approval.clockOut,
    location: approval.location || '',
    kilometers: approval.kilometers || '',
    notes: approval.notes || '',
    source: 'clock-approved'
  });
  createAlert({ role: 'employee', text: `Your clock record for ${fmtDate(approval.date)} was approved.`, createdAt: new Date().toISOString() });
  saveState(); render();
}
function declineClockApproval(id) {
  const approval = (state.clockApprovals || []).find(r => r.id === id);
  if (!approval) return;
  approval.status = 'declined';
  createAlert({ role: 'employee', text: `Your clock record for ${fmtDate(approval.date)} needs review.`, createdAt: new Date().toISOString() });
  saveState(); render();
}
function approveAllPending() {
  const clockIds = (state.clockApprovals || []).filter(r => r.status === 'pending').map(r => r.id);
  const manualIds = state.manualRequests.filter(r => r.status === 'pending').map(r => r.id);
  clockIds.forEach(id => approveClockApproval(id));
  manualIds.forEach(id => approveRequest(id));
  if (!clockIds.length && !manualIds.length) {
    setMessage('No pending approvals to approve.');
    return;
  }
  setMessage('All pending approvals approved.');
}

function approveRequest(id) {
  const req = state.manualRequests.find(r=>r.id===id);
  if (!req) return;
  req.status = 'approved';
  const shift = req.relatedShiftId ? shiftById(req.relatedShiftId) : null;
  state.clockRecords.unshift({ id: uid('clock'), userId: req.userId, shiftId: req.relatedShiftId || null, clientId: shift?.clientId || null, clientName: req.relatedName || (shift ? clientNameForShift(shift) : 'Shift'), date: req.date, clockIn: `${req.date}T${req.start}:00`, clockOut: `${req.date}T${req.end}:00`, location: req.location, notes: req.notes || '', source: 'manual-approved' });
  createAlert({ role: 'employee', text: `Your manual time entry for ${fmtDate(req.date)} was approved.`, createdAt: new Date().toISOString() });
  saveState(); render();
}
function declineRequest(id) { const req = state.manualRequests.find(r=>r.id===id); if (!req) return; req.status='declined'; saveState(); render(); }


function normalizeImportedRow(row) {
  return Object.fromEntries(Object.entries(row || {}).map(([k, v]) => [String(k).trim().toLowerCase(), String(v ?? '').trim()]));
}

function parseTabularText(raw) {
  const text = String(raw || '').replace(/\r/g, '').trim();
  if (!text) return [];
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headerLine = lines[0];
  const delimiter = headerLine.includes('\t') ? '\t' : (headerLine.includes('|') ? '|' : (headerLine.includes(';') ? ';' : ','));
  const headers = headerLine.split(delimiter).map(h => String(h).trim());
  return lines.slice(1).map(line => {
    const cols = line.split(delimiter);
    const obj = {};
    headers.forEach((header, index) => {
      obj[header] = cols[index] ?? '';
    });
    return obj;
  });
}

function readImportRows(file, onRows) {
  const isSpreadsheet = /\.(xlsx|xls|xlsm|xlsb|csv|tsv|ods)$/i.test(file.name || '');
  const isTextLike = /\.(txt|text|doc|csv|tsv)$/i.test(file.name || '');
  const reader = new FileReader();
  reader.onload = event => {
    try {
      let rows = [];
      const data = event.target.result;
      if (isSpreadsheet) {
        const workbook = XLSX.read(data, { type: /\.(csv|tsv)$/i.test(file.name || '') ? 'binary' : 'array' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
      } else if (isTextLike) {
        rows = parseTabularText(data);
      }
      onRows(rows);
    } catch (error) {
      console.error(error);
      setMessage('That import file could not be read.');
    }
  };
  if (isSpreadsheet && !/\.(csv|tsv)$/i.test(file.name || '')) reader.readAsArrayBuffer(file);
  else reader.readAsText(file);
}

function parseClientFile(file) {
  readImportRows(file, (rows, meta = {}) => {
    if (!rows.length) {
      setMessage(meta.isWordBinary ? 'Word .doc/.docx imports are limited in this build. Export the table as Excel, CSV, TXT, RTF, or HTML first.' : 'No client rows were found in that file.');
      return;
    }
    let added = 0, updated = 0;
    rows.forEach(row => {
      const normalized = normalizeImportedRow(row);
      const name = normalized.name || normalized.client || normalized['client name'] || normalized.company || normalized.business || '';
      if (!name) return;
      const address = normalized.address || normalized.location || normalized.suburb || '';
      const phone = normalized.phone || normalized.mobile || normalized.telephone || '';
      const email = normalized.email || normalized['email address'] || '';
      const notes = normalized.notes || normalized.note || normalized.details || '';
      let existing = state.clients.find(c =>
        String(c.name || '').toLowerCase() === name.toLowerCase() ||
        (!!email && String(c.email || '').toLowerCase() === email.toLowerCase()) ||
        (!!phone && normalizePhone(c.phone || '') === normalizePhone(phone))
      );
      if (existing) {
        existing.address = address || existing.address;
        existing.phone = phone || existing.phone;
        existing.email = email || existing.email;
        existing.notes = notes || existing.notes;
        updated += 1;
      } else {
        state.clients.push({ id: uid('client'), name, address, phone, email, notes });
        added += 1;
      }
    });
    if (!added && !updated) {
      setMessage('No valid client rows were found. Check that the file has columns like Name, Address, Phone, Email, or Notes.');
      return;
    }
    saveState(); render(); setMessage(`Imported ${added} new client${added===1?'':'s'}${updated ? ` and updated ${updated}` : ''}.`);
  });
}


function parseTeamFile(file) {
  readImportRows(file, (rows, meta = {}) => {
    if (!rows.length) {
      setMessage(meta.isWordBinary ? 'Word .doc/.docx imports are limited in this build. Export the table as Excel, CSV, TXT, RTF, or HTML first.' : 'No team rows were found in that file.');
      return;
    }
    let added = 0, updated = 0;
    rows.forEach(row => {
      const normalized = normalizeImportedRow(row);
      const name = normalized.name || normalized.employee || normalized['employee name'] || normalized['full name'] || normalized.staff || '';
      if (!name) return;
      const email = normalized.email || normalized['email address'] || '';
      const phone = normalized.phone || normalized.mobile || normalized.telephone || '';
      const title = normalized.title || normalized.role || normalized.position || 'Employee';
      const address = normalized.address || normalized.suburb || normalized.location || '';
      const basicInfo = normalized.notes || normalized.note || normalized['basic info'] || normalized.details || '';
      const requestedRole = /admin/i.test(normalized.access || normalized.permission || normalized.role || '') ? 'admin' : 'employee';

      let existing = state.users.find(u =>
        (!!email && String(u.email || '').toLowerCase() === email.toLowerCase()) ||
        (!!phone && normalizePhone(u.phone || '') === normalizePhone(phone)) ||
        String(u.name || '').toLowerCase() === name.toLowerCase()
      );

      if (existing) {
        existing.name = name || existing.name;
        existing.email = email || existing.email;
        existing.phone = phone || existing.phone;
        existing.title = title || existing.title;
        existing.address = address || existing.address;
        existing.basicInfo = basicInfo || existing.basicInfo;
        existing.role = existing.id === 'u1' ? 'admin' : requestedRole;
        existing.status = 'active';
        updated += 1;
      } else {
        state.users.push({
          id: uid('user'),
          status: 'active',
          role: requestedRole,
          name,
          title,
          email,
          phone,
          address,
          dateOfBirth: '',
          basicInfo,
          password: 'staff123'
        });
        added += 1;
      }
    });
    if (!added && !updated) {
      setMessage('No valid team rows were found. Check that the file has columns like Name, Email, Phone, Role, or Title.');
      return;
    }
    saveState(); render(); setMessage(`Imported ${added} employee${added===1?'':'s'}${updated ? ` and updated ${updated}` : ''}.`);
  });
}



// Global event delegation
window.addEventListener('click', event => {
  const btn = event.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (!action) return;
  if (action !== 'open-directions') event.preventDefault();
  switch (action) {
    case 'set-login-role':
      state.loginRole = btn.dataset.role; saveState(); render(); break;
    case 'set-tab': setTab(btn.dataset.tab); break;
    case 'open-glance-alert': openGlanceAlert(btn.dataset.itemType || '', btn.dataset.itemId || '', btn.dataset.threadId || ''); break;
    case 'open-alert-item': openAlertItem(btn.dataset.alertId || ''); break;
    case 'scroll-home-section': { const section = document.getElementById(btn.dataset.target || ''); if (section && typeof section.scrollIntoView === 'function') section.scrollIntoView({ behavior: 'smooth', block: 'start' }); break; }
    case 'open-pending-approvals': { const user = currentUser(); state.activeTab = 'clock'; state.showMoreMenu = false; state.showChatStarter = false; state.showAttachmentSheet = false; state.composerAttachments = []; state.mobileThreadOpen = false; state.postRenderScrollTarget = user?.role === 'admin' ? 'admin-pending-approvals' : 'employee-pending-approvals'; saveState(); render(); break; }
    case 'open-more': state.showMoreMenu = true; saveState(); render(); break;
    case 'close-more': state.showMoreMenu = false; saveState(); render(); break;
    case 'toggle-chat-starter': state.showChatStarter = !state.showChatStarter; saveState(); render(); break;
    case 'message-admin': openDirectMessage('u1'); break;
    case 'open-team-chat': state.selectedThreadId = 'team-all'; state.activeTab = 'inbox'; state.mobileThreadOpen = true; state.showChatStarter = false; saveState(); render(); break;
    case 'open-chat-user': openDirectMessage(btn.dataset.userId); break;
    case 'toggle-attachment-sheet': state.showAttachmentSheet = !state.showAttachmentSheet; saveState(); render(); break;
    case 'pick-attachment': { openAttachmentPicker(btn.dataset.kind || 'file'); break; }
    case 'remove-attachment': { const idx = Number(btn.dataset.index); if (!Number.isNaN(idx)) { state.composerAttachments.splice(idx,1); saveState(); render(); } break; }
    case 'logout': logout(); break;
    case 'move-roster': moveRoster(Number(btn.dataset.offset || 0)); break;
    case 'set-roster-date': state.rosterDate = btn.dataset.date; saveState(); render(); break;
    case 'open-clock-shift': state.activeTab = 'roster'; if (btn.dataset.date) { state.rosterDate = btn.dataset.date; state.rosterWeekAnchor = btn.dataset.date; } saveState(); render(); break;
    case 'open-add-shift': openModal('shift'); break;
    case 'edit-shift': openModal('shift', { shift: structuredClone(shiftById(btn.dataset.shiftId)) }); break;
    case 'open-shift': openModal('shift-details', { shift: shiftById(btn.dataset.shiftId) }); break;
    case 'close-modal': closeModal(); break;
    case 'start-shift': if (startShift(btn.dataset.shiftId)) closeModal(); break;
    case 'clock-out': clockOut(); break;
    case 'toggle-clock-submit-details': state.showClockSubmissionDetails = !state.showClockSubmissionDetails; saveState(); render(); break;
    case 'resume-clock-submit-review': state.activeTab = 'clock'; state.clockView = 'submit-review'; state.showClockSubmissionDetails = true; saveState(); render(); break;
    case 'toggle-admin-alert-tray': state.showAdminAlertTray = !state.showAdminAlertTray; saveState(); render(); break;
    case 'open-admin-alert-preview': { const alertId = btn.dataset.alertId || ''; const alert = (state.alerts || []).find(a => a.id === alertId); const user = currentUser(); if (user && alertId) markAlertRead(alertId, user.id, { save: false }); state.showAdminAlertTray = false; if (alert?.kind === 'clock-approval') { state.activeTab = 'clock'; state.clockView = 'main'; state.postRenderScrollTarget = 'admin-pending-approvals'; saveState(); render(); } else { openAlertItem(alertId); } break; }
    case 'open-manual-request': openModal('manual'); break;
    case 'open-timesheet-review': state.activeTab = 'clock'; state.clockView = 'review'; state.reviewWeekAnchor = state.rosterDate || todayISO(); state.showAdminAlertTray = false; saveState(); render(); break;
    case 'back-to-clock-main': state.clockView = 'main'; state.showAdminAlertTray = false; saveState(); render(); break;
    case 'move-review-week': state.reviewWeekAnchor = addDays(startOfWeek(state.reviewWeekAnchor || todayISO()), Number(btn.dataset.offset || 0)); saveState(); render(); break;
    case 'move-admin-timesheet-week': state.rosterWeekAnchor = addDays(startOfWeek(state.rosterWeekAnchor || todayISO()), Number(btn.dataset.offset || 0)); state.rosterDate = state.rosterWeekAnchor; saveState(); render(); break;
    case 'move-admin-timesheet-user': {
      const employees = adminTimesheetEmployees();
      if (!employees.length) break;
      const currentId = adminTimesheetSelectedUserId();
      const currentIndex = Math.max(0, employees.findIndex(person => person.id === currentId));
      const step = Number(btn.dataset.offset || 0);
      const nextIndex = (currentIndex + step + employees.length) % employees.length;
      state.adminTimesheetUserId = employees[nextIndex].id;
      state.adminTimesheetSearch = '';
      saveState(); render();
      break; }
    case 'select-admin-timesheet-user': {
      if (btn.dataset.userId) {
        state.adminTimesheetUserId = btn.dataset.userId;
        state.adminTimesheetSearch = '';
        saveState(); render();
      }
      break; }
    case 'edit-timesheet-entry': { const shift = shiftById(btn.dataset.shiftId); if (shift) openModal('manual', { prefill: { date: shift.date, relatedShiftId: shift.id, relatedName: clientNameForShift(shift), location: shift.location, shiftStart: shift.start, shiftEnd: shift.end, notes: '' } }); break; }
    case 'open-admin-timesheet-entry': openAdminTimesheetEntry(btn.dataset.entryType || '', btn.dataset.entryId || ''); break;
    case 'approve-request': approveRequest(btn.dataset.requestId); break;
    case 'approve-clock-approval': approveClockApproval(btn.dataset.approvalId); break;
    case 'approve-all-pending': approveAllPending(); break;
    case 'decline-clock-approval': declineClockApproval(btn.dataset.approvalId); break;
    case 'decline-request': declineRequest(btn.dataset.requestId); break;
    case 'open-directions': openDirections(btn.dataset.address); break;
    case 'open-thread': openThread(btn.dataset.threadId); break;
    case 'back-inbox': state.mobileThreadOpen = false; saveState(); render(); break;
    case 'import-clients': document.getElementById('client-import-input')?.click(); break;
    case 'import-team': document.getElementById('team-import-input')?.click(); break;
    case 'open-client-modal': {
      const draft = captureShiftDraftFromForm();
      openModal('client', draft ? { returnTo: { type: 'shift', data: { shift: draft } } } : {});
      break; }
    case 'edit-client': openModal('client', { client: structuredClone(state.clients.find(c=>c.id===btn.dataset.clientId)) }); break;
    case 'open-user-modal': openModal('user'); break;
    case 'edit-user': openModal('user', { user: structuredClone(state.users.find(u=>u.id===btn.dataset.userId)) }); break;
    case 'toggle-user-admin': {
      const target = state.users.find(u => u.id === btn.dataset.userId);
      if (target && target.id !== 'u1') {
        target.role = target.role === 'admin' ? 'employee' : 'admin';
        setMessage(target.role === 'admin' ? `${target.name} is now an admin.` : `${target.name} moved back to employee.`);
        saveState(); render();
      }
      break; }
    case 'archive-user': {
      const u = state.users.find(x=>x.id===btn.dataset.userId); if (u) u.status='archived'; saveState(); render(); break; }
    case 'restore-user': {
      const u = state.users.find(x=>x.id===btn.dataset.userId); if (u) u.status='active'; saveState(); render(); break; }
    case 'select-all-staff': {
      document.querySelectorAll('#shift-form input[name="employeeIds"]').forEach(el => el.checked = true);
      syncStaffPreview();
      break; }
    case 'clear-all-staff': {
      document.querySelectorAll('#shift-form input[name="employeeIds"]').forEach(el => el.checked = false);
      syncStaffPreview();
      break; }
    case 'delete-doc': {
      state.documents = state.documents.filter(d => d.id !== btn.dataset.docId); saveState(); render(); break; }
  }
});

window.addEventListener('submit', event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  if (form.id === 'login-form') {
    submitLogin(form); return;
  }
  if (form.id === 'message-form') {
    const input = form.querySelector('#message-input');
    const text = input.value.trim();
    const attachments = [...(state.composerAttachments || [])];
    if (!text && !attachments.length) return;
    const thread = state.threads.find(t=>t.id===state.selectedThreadId);
    const user = currentUser();
    thread.messages.push({ id: uid('msg'), authorId: user.id, text, attachments, createdAt: new Date().toISOString() });
    input.value='';
    state.composerAttachments = [];
    state.showAttachmentSheet = false;
    saveState(); render(); return;
  }

  if (form.id === 'admin-timesheet-search-form') {
    const query = String(new FormData(form).get('adminTimesheetUserSearch') || '').trim();
    state.adminTimesheetSearch = query;
    const exact = adminTimesheetEmployees().find(person => person.name.toLowerCase() === query.toLowerCase());
    if (exact) {
      state.adminTimesheetUserId = exact.id;
      state.adminTimesheetSearch = '';
    }
    saveState(); render(); return;
  }
  if (form.id === 'client-form') {
    const id = form.dataset.clientId;
    const payload = Object.fromEntries(new FormData(form).entries());
    const returnTo = state.modal?.data?.returnTo ? structuredClone(state.modal.data.returnTo) : null;
    if (id) {
      Object.assign(state.clients.find(c=>c.id===id), payload);
      setMessage('Client updated.');
    } else {
      const createdClient = { id: uid('client'), ...payload };
      state.clients.push(createdClient);
      if (returnTo?.type === 'shift' && returnTo.data?.shift) {
        returnTo.data.shift.clientId = createdClient.id;
        returnTo.data.shift.customClient = '';
      }
      setMessage('Client added.');
    }
    if (returnTo) state.modal = returnTo; else state.modal = null;
    saveState();
    render();
    return;
  }
  if (form.id === 'user-form') {
    const id = form.dataset.userId;
    const payload = Object.fromEntries(new FormData(form).entries());
    if (id) {
      const user = state.users.find(u=>u.id===id);
      const currentPassword = user.password;
      Object.assign(user, payload);
      user.password = payload.password ? String(payload.password) : currentPassword;
      setMessage('User updated.');
    } else {
      state.users.push({ id: uid('user'), status:'active', basicInfo:'', address:'', dateOfBirth:'', password: payload.password || 'staff123', ...payload });
      setMessage('User added.');
    }
    saveState(); closeModal(); return;
  }
  if (form.id === 'shift-form') {
    const id = form.dataset.shiftId;
    const fd = new FormData(form);
    const employeeIds = fd.getAll('employeeIds');
    const start = String(fd.get('start') || '').trim();
    const end = String(fd.get('end') || '').trim();
    const clientId = String(fd.get('clientId') || '').trim();
    const customClient = String(fd.get('customClient') || '').trim();
    let finalClientId = clientId;
    if (!finalClientId && customClient) {
      const existing = state.clients.find(c => c.name.toLowerCase() === customClient.toLowerCase());
      if (existing) finalClientId = existing.id;
      else {
        const created = { id: uid('client'), name: customClient, address: String(fd.get('location')||''), phone:'', email:'', notes:'' };
        state.clients.push(created);
        finalClientId = created.id;
      }
    }
    const payload = { clientId: finalClientId, date: String(fd.get('date')||''), start, end, location: String(fd.get('location')||''), notes: String(fd.get('notes')||''), employeeIds, theme: String(fd.get('theme') || 'sage'), status: 'Published' };
    if (id) Object.assign(state.shifts.find(s=>s.id===id), payload);
    else state.shifts.push({ id: uid('shift'), ...payload });
    saveState(); closeModal(); return;
  }
  if (form.id === 'doc-form') {
    const fd = new FormData(form);
    const file = fd.get('file');
    const name = file && file.name ? file.name : 'document';
    state.documents.unshift({ id: uid('doc'), userId: String(fd.get('userId')||currentUser().id), title: String(fd.get('title')||name), type: String(fd.get('type')||'Document'), note: String(fd.get('note')||''), name, uploadedAt: new Date().toISOString() });
    saveState(); render(); setMessage('Document saved.'); return;
  }
  if (form.id === 'manual-form') {
    const fd = new FormData(form);
    const user = currentUser();
    const editRequestId = form.dataset.editRequestId || '';
    const relatedShiftId = String(fd.get('relatedShiftId')||'');
    const relatedShift = shiftById(relatedShiftId);
    const payload = {
      userId: user.id,
      status: 'pending',
      date: String(fd.get('date')||''),
      start: String(fd.get('start')||''),
      end: String(fd.get('end')||''),
      relatedShiftId: relatedShiftId || null,
      relatedName: (String(fd.get('relatedName') || '').trim() || (relatedShift ? clientNameForShift(relatedShift) : '')),
      location: String(fd.get('location')||''),
      notes: String(fd.get('notes')||'')
    };
    if (editRequestId) {
      Object.assign(state.manualRequests.find(r => r.id === editRequestId) || {}, payload);
    } else {
      state.manualRequests.unshift({ id: uid('manual'), ...payload });
    }
    createAlert({ role: 'admin', kind: 'manual-request', previewTitle: 'Timesheet correction waiting', previewBody: `${user.name} · ${payload.relatedName || 'Manual entry'} · ${fmtTime(payload.start)} – ${fmtTime(payload.end)}`, text: `${user.name} sent a timesheet correction for approval.`, createdAt: new Date().toISOString() });
    saveState(); closeModal(); return;
  }

if (form.id === 'admin-timesheet-form') {
  const fd = new FormData(form);
  const entryType = form.dataset.entryType || '';
  const entryId = form.dataset.entryId || '';
  const relatedShiftId = String(fd.get('relatedShiftId') || '');
  const relatedShift = shiftById(relatedShiftId);
  const date = String(fd.get('date') || '');
  const start = String(fd.get('start') || '');
  const end = String(fd.get('end') || '');
  const relatedName = (String(fd.get('relatedName') || '').trim() || (relatedShift ? clientNameForShift(relatedShift) : 'Shift'));
  const location = String(fd.get('location') || '');
  const notes = String(fd.get('notes') || '');
  if (entryType === 'approved') {
    const record = state.clockRecords.find(r => r.id === entryId);
    if (record) {
      record.shiftId = relatedShiftId || null;
      record.clientId = relatedShift?.clientId || record.clientId || null;
      record.clientName = relatedName;
      record.date = date;
      record.clockIn = `${date}T${start}:00`;
      record.clockOut = `${date}T${end}:00`;
      record.location = location;
      record.notes = notes;
      createAlert({ role: 'employee', text: `Admin updated your timesheet entry for ${fmtDate(date)}.`, createdAt: new Date().toISOString() });
    }
    saveState();
    setMessage('Timesheet entry updated.');
    closeModal();
    return;
  }
  if (entryType === 'pending-clock') {
    const approval = (state.clockApprovals || []).find(r => r.id === entryId);
    if (approval) {
      approval.shiftId = relatedShiftId || null;
      approval.clientId = relatedShift?.clientId || approval.clientId || null;
      approval.clientName = relatedName;
      approval.date = date;
      approval.clockIn = `${date}T${start}:00`;
      approval.clockOut = `${date}T${end}:00`;
      approval.location = location;
      approval.notes = notes;
      approveClockApproval(entryId);
      setMessage('Entry updated and approved.');
      closeModal();
      return;
    }
  }
  if (entryType === 'pending-manual') {
    const request = state.manualRequests.find(r => r.id === entryId);
    if (request) {
      request.relatedShiftId = relatedShiftId || null;
      request.relatedName = relatedName;
      request.date = date;
      request.start = start;
      request.end = end;
      request.location = location;
      request.notes = notes;
      approveRequest(entryId);
      setMessage('Entry updated and approved.');
      closeModal();
      return;
    }
  }
}

  if (form.id === 'clock-submit-form') {
    const fd = new FormData(form);
    const user = currentUser();
    const draft = state.clockSubmissionDraft;
    if (!user || !draft) return;
    const start = String(fd.get('start') || timeSlice(draft.clockIn));
    const end = String(fd.get('end') || timeSlice(draft.clockOut));
    const location = String(fd.get('location') || draft.location || '');
    const kilometers = String(fd.get('kilometers') || '').trim();
    const notes = String(fd.get('notes') || '').trim();
    state.clockApprovals = state.clockApprovals || [];
    const approval = {
      id: uid('approval'),
      userId: draft.userId,
      shiftId: draft.shiftId || null,
      clientId: draft.clientId || null,
      clientName: draft.clientName || (draft.shiftId ? clientNameForShift(shiftById(draft.shiftId) || { clientId: draft.clientId }) : clientById(draft.clientId)?.name || 'Shift'),
      date: draft.date,
      clockIn: `${draft.date}T${start}:00`,
      clockOut: `${draft.date}T${end}:00`,
      location,
      kilometers,
      notes,
      submittedAt: new Date().toISOString(),
      status: 'pending',
      source: 'clock-submitted'
    };
    state.clockApprovals.unshift(approval);
    const shift = approval.shiftId ? shiftById(approval.shiftId) : null;
    createAlert(buildClockApprovalAlertPayload(user, approval, shift));
    state.clockSubmissionDraft = null;
    state.showClockSubmissionDetails = false;
    state.clockView = 'main';
    saveState();
    render();
    setMessage('Shift sent to admin for approval.');
    return;
  }

  if (form.id === 'account-form') {
    const user = currentUser();
    const fd = new FormData(form);
    user.name = String(fd.get('name')||user.name);
    user.title = String(fd.get('title')||'');
    user.email = String(fd.get('email')||user.email);
    user.phone = String(fd.get('phone')||'');
    user.address = String(fd.get('address')||'');
    user.dateOfBirth = String(fd.get('dateOfBirth')||'');
    user.basicInfo = String(fd.get('basicInfo')||'');
    const newPassword = String(fd.get('password')||'').trim();
    if (newPassword) user.password = newPassword;
    saveState(); setMessage('Profile saved.'); return render();
  }
});

const clientImportInput = document.getElementById('client-import-input');
if (clientImportInput) clientImportInput.addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (file) parseClientFile(file);
  event.target.value = '';
});

const teamImportInput = document.getElementById('team-import-input');
if (teamImportInput) teamImportInput.addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (file) parseTeamFile(file);
  event.target.value = '';
});

window.addEventListener('click', event => {
  if (event.target.id === 'more-overlay') { state.showMoreMenu = false; saveState(); render(); }
  if (event.target.closest && !event.target.closest('.chat-starter-sheet') && !event.target.closest('[data-action="toggle-chat-starter"]') && state.showChatStarter && event.target.closest('.inbox-list-panel')) { state.showChatStarter = false; saveState(); render(); return; }
  if (event.target.id === 'modal-overlay') { closeModal(); }
});

window.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (state.modal) { closeModal(); return; }
    if (state.showMoreMenu) { state.showMoreMenu = false; saveState(); render(); }
  }
});


function syncStaffPreview() {
  const checked = [...document.querySelectorAll('#shift-form input[name="employeeIds"]:checked')];
  const inputField = document.getElementById('staff-search');
  if (inputField) {
    const names = checked.map(el => el.closest('.check-card')?.querySelector('strong')?.textContent || '').filter(Boolean);
    const count = names.length;
    const displayValue = count ? `${count} employee${count === 1 ? '' : 's'} selected` : '';
    inputField.dataset.selectedDisplay = displayValue;
    inputField.dataset.selectedNames = names.join(', ');
    if (document.getElementById('staff-dropdown-panel')?.hidden) {
      inputField.value = displayValue;
    }
    inputField.title = names.join(', ');
  }
}

function openAttachmentPicker(kind = 'file') {
  const picker = document.getElementById('chat-attachment-input') || (() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'chat-attachment-input';
    input.hidden = true;
    document.body.appendChild(input);
    return input;
  })();
  picker.accept = kind === 'image' ? 'image/*' : (kind === 'video' ? 'video/*' : '*/*');
  picker.onchange = () => {
    const files = [...(picker.files || [])].map(file => ({ name: file.name, type: file.type, size: file.size }));
    if (files.length) {
      state.composerAttachments = [...(state.composerAttachments || []), ...files];
      state.showAttachmentSheet = false;
      saveState();
      render();
    }
    picker.value = '';
  };
  picker.click();
}
function wireInteractiveHelpers() {
  if (window.__earthrosterClockInterval) {
    clearInterval(window.__earthrosterClockInterval);
    window.__earthrosterClockInterval = null;
  }
  const bindLiveClock = () => {
    const liveOutputs = [...document.querySelectorAll('.live-clock-output[data-clock-in]')];
    if (!liveOutputs.length) return;
    const update = () => {
      liveOutputs.forEach(node => {
        node.textContent = node.dataset.format === 'clock-face' ? fmtLiveClockFaceFromIso(node.dataset.clockIn) : fmtLiveDurationFromIso(node.dataset.clockIn, true);
      });
    };
    update();
    window.__earthrosterClockInterval = window.setInterval(update, 1000);
  };
  const staffSearch = document.getElementById('staff-search');
  const staffPanelSearch = document.getElementById('staff-panel-search');
  const staffPanel = document.getElementById('staff-dropdown-panel');
  const staffTrigger = document.getElementById('staff-input-trigger');
  const staffCombo = document.getElementById('staff-combo-shell');
  const staffDone = document.getElementById('done-staff-picker');
  const staffCancel = document.getElementById('cancel-staff-picker');
  const staffClose = document.getElementById('close-staff-picker');
  const clientSearchCombo = document.getElementById('client-search-combo');
  const clientPanel = document.getElementById('client-dropdown-panel');
  const clientTrigger = document.getElementById('client-input-trigger');
  const clientCombo = document.getElementById('client-combo-shell');
  const clientDone = document.getElementById('done-client-picker');
  const clientCancel = document.getElementById('cancel-client-picker');
  const themePanel = document.getElementById('theme-dropdown-panel');
  const themeTrigger = document.getElementById('theme-input-trigger');
  const themeCombo = document.getElementById('theme-combo-shell');
  const themeLabel = document.getElementById('theme-trigger-label');
  const themeDot = document.getElementById('theme-trigger-dot');
  let staffDraftSelection = [];
  let staffDraftQuery = '';
  let clientDraftSelection = '';
  let clientDraftQuery = '';
  let themeDraftSelection = '';

  const syncPickerDisplays = () => {
    const dateValue = document.querySelector('#shift-form [name="date"]')?.value || '';
    const startValue = document.querySelector('#shift-form [name="start"]')?.value || '';
    const endValue = document.querySelector('#shift-form [name="end"]')?.value || '';
    const dateNode = document.querySelector('[data-display-for="date"]');
    const startNode = document.querySelector('[data-display-for="start"]');
    const endNode = document.querySelector('[data-display-for="end"]');
    if (dateNode) dateNode.textContent = fmtUsDateDisplay(dateValue);
    if (startNode) startNode.textContent = fmtTimeDisplay(startValue);
    if (endNode) endNode.textContent = fmtTimeDisplay(endValue);
  };
  const syncHours = () => {
    const start = document.querySelector('#shift-form [name="start"]')?.value || '00:00';
    const end = document.querySelector('#shift-form [name="end"]')?.value || '00:00';
    const out = document.getElementById('shift-hours-display');
    if (out) out.textContent = fmtDuration(minsBetween(start, end));
    syncPickerDisplays();
  };
  const checkedStaffIds = () => [...document.querySelectorAll('#shift-form input[name="employeeIds"]:checked')].map(el => el.value);
  const applyCheckedStaff = (ids) => {
    document.querySelectorAll('#shift-form input[name="employeeIds"]').forEach(el => {
      el.checked = ids.includes(el.value);
    });
    syncStaffPreview();
  };
  const selectedStaffNames = () => [...document.querySelectorAll('#shift-form input[name="employeeIds"]:checked')].map(el => el.closest('.check-card')?.querySelector('strong')?.textContent || '').filter(Boolean);
  const applyStaffQuery = (raw = '') => {
    const q = raw.trim().toLowerCase();
    document.querySelectorAll('#staff-check-grid .check-card').forEach(card => {
      const name = card.dataset.name || '';
      card.style.display = !q || name.includes(q) ? '' : 'none';
    });
    if (staffPanelSearch && staffPanelSearch.value !== raw) {
      staffPanelSearch.value = raw;
    }
  };
  const syncStaffInput = () => {
    if (!staffSearch) return;
    const names = selectedStaffNames();
    const count = names.length;
    const displayValue = count ? `${count} employee${count === 1 ? '' : 's'} selected` : '';
    staffSearch.dataset.selectedDisplay = displayValue;
    staffSearch.dataset.selectedNames = names.join(', ');
    staffSearch.placeholder = 'Search employee name';
    staffSearch.value = displayValue;
    staffSearch.title = names.join(', ');
    if (staffPanelSearch) {
      staffPanelSearch.value = staffDraftQuery || '';
      staffPanelSearch.placeholder = 'Search employee name';
    }
  };
  const resetStaffFilter = () => {
    staffDraftQuery = '';
    if (staffPanelSearch) staffPanelSearch.value = '';
    applyStaffQuery('');
  };
  const toggleStaff = (open, opts = {}) => {
    if (!staffPanel || !staffTrigger || !staffCombo) return;
    const nextOpen = typeof open === 'boolean' ? open : staffPanel.hidden;
    if (nextOpen) {
      staffDraftSelection = checkedStaffIds();
      toggleClient(false);
      toggleTheme(false);
    }
    if (!nextOpen && opts.revert) applyCheckedStaff(staffDraftSelection);
    staffPanel.hidden = !nextOpen;
    staffTrigger.setAttribute('aria-expanded', String(nextOpen));
    staffCombo.setAttribute('aria-expanded', String(nextOpen));
    document.documentElement.classList.toggle('v196-modal-panel-open', nextOpen);
    document.body.classList.toggle('v196-modal-panel-open', nextOpen);
    syncStaffInput();
    if (!nextOpen) {
      resetStaffFilter();
      staffPanelSearch?.blur();
      staffSearch?.blur();
    } else {
      applyStaffQuery(staffDraftQuery);
      window.setTimeout(() => staffPanelSearch?.focus(), 0);
    }
  };
  const checkedClientId = () => document.querySelector('#shift-form input[name="clientId"]:checked')?.value || '';
  const applyCheckedClient = (id) => {
    document.querySelectorAll('#shift-form input[name="clientId"]').forEach(el => {
      el.checked = !!id && el.value === id;
    });
    syncClientInput({ open: false });
  };
  const selectedClientName = () => document.querySelector('#shift-form input[name="clientId"]:checked')?.closest('.check-card')?.querySelector('strong')?.textContent || '';
  const checkedThemeKey = () => document.querySelector('#shift-form input[name="theme"]:checked')?.value || 'sage';
  const applyCheckedTheme = (key) => {
    document.querySelectorAll('#shift-form input[name="theme"]').forEach(el => {
      el.checked = el.value === key;
      el.closest('.compact-theme-option')?.classList.toggle('active', el.value === key);
    });
    syncThemeInput();
  };
  const syncThemeInput = () => {
    const option = shiftThemeOption(checkedThemeKey());
    if (themeLabel) themeLabel.textContent = option.label;
    if (themeDot) themeDot.style.background = option.accent;
    if (themeTrigger) {
      themeTrigger.setAttribute('title', option.label);
      themeTrigger.setAttribute('aria-label', `Choose shift colour: ${option.label}`);
    }
    document.querySelectorAll('#theme-check-grid .compact-theme-option').forEach(card => {
      const input = card.querySelector('input[name="theme"]');
      card.classList.toggle('active', !!input?.checked);
    });
    document.querySelectorAll('.v196-theme-quick').forEach(btn => {
      const active = btn.dataset.themeKey === option.key;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  };
  const applyClientQuery = (raw = '') => {
    if (!clientSearchCombo) return;
    const q = raw.trim().toLowerCase();
    document.querySelectorAll('#client-check-grid .check-card').forEach(card => {
      const name = card.dataset.name || '';
      card.style.display = !q || name.includes(q) ? '' : 'none';
    });
  };
  const syncClientInput = (opts = {}) => {
    if (!clientSearchCombo) return;
    const name = selectedClientName();
    clientSearchCombo.dataset.selectedDisplay = name;
    clientSearchCombo.dataset.selectedName = name;
    clientSearchCombo.placeholder = 'Search client name';
    if (opts.open) {
      clientSearchCombo.value = clientDraftQuery || '';
    } else {
      clientSearchCombo.value = name;
    }
    clientSearchCombo.title = name;
  };
  const resetClientFilter = () => {
    clientDraftQuery = '';
    applyClientQuery('');
  };
  const toggleClient = (open, opts = {}) => {
    if (!clientPanel || !clientTrigger || !clientCombo) return;
    const nextOpen = typeof open === 'boolean' ? open : clientPanel.hidden;
    if (nextOpen) {
      clientDraftSelection = checkedClientId();
      toggleStaff(false);
      toggleTheme(false);
    }
    if (!nextOpen && opts.revert) applyCheckedClient(clientDraftSelection);
    clientPanel.hidden = !nextOpen;
    clientTrigger.setAttribute('aria-expanded', String(nextOpen));
    clientCombo.setAttribute('aria-expanded', String(nextOpen));
    syncClientInput({ open: nextOpen });
    if (!nextOpen) {
      resetClientFilter();
      clientSearchCombo?.blur();
    } else {
      applyClientQuery(clientDraftQuery);
      window.setTimeout(() => clientSearchCombo?.focus(), 0);
    }
  };
  const toggleTheme = (open, opts = {}) => {
    if (!themePanel || !themeTrigger || !themeCombo) return;
    const nextOpen = typeof open === 'boolean' ? open : themePanel.hidden;
    if (nextOpen) {
      themeDraftSelection = checkedThemeKey();
      toggleClient(false);
      toggleStaff(false);
    }
    if (!nextOpen && opts.revert && themeDraftSelection) applyCheckedTheme(themeDraftSelection);
    themePanel.hidden = !nextOpen;
    themeTrigger.setAttribute('aria-expanded', String(nextOpen));
    themeCombo.setAttribute('aria-expanded', String(nextOpen));
  };
  if (staffTrigger && !staffTrigger.dataset.bound) {
    staffTrigger.dataset.bound = '1';
    staffTrigger.addEventListener('click', () => {
      const currentDisplay = staffSearch?.dataset.selectedDisplay || '';
      const typedValue = staffSearch && staffSearch.value !== currentDisplay ? staffSearch.value : '';
      staffDraftQuery = typedValue;
      toggleStaff();
      if (!staffPanel?.hidden) {
        if (staffPanelSearch) staffPanelSearch.value = typedValue;
        applyStaffQuery(staffDraftQuery);
      }
    });
  }
  if (staffSearch && !staffSearch.dataset.bound) {
    staffSearch.dataset.bound = '1';
    staffSearch.addEventListener('input', () => {
      const currentDisplay = staffSearch.dataset.selectedDisplay || '';
      staffDraftQuery = staffSearch.value === currentDisplay ? '' : staffSearch.value;
      if (!staffPanel?.hidden && staffPanelSearch) {
        staffPanelSearch.value = staffDraftQuery;
        applyStaffQuery(staffDraftQuery);
      }
    });
    staffSearch.addEventListener('blur', () => {
      if (staffPanel?.hidden) {
        syncStaffInput();
      }
    });
  }
  if (staffPanelSearch && !staffPanelSearch.dataset.bound) {
    staffPanelSearch.dataset.bound = '1';
    staffPanelSearch.addEventListener('input', () => {
      staffDraftQuery = staffPanelSearch.value;
      applyStaffQuery(staffDraftQuery);
    });
  }
  if (clientTrigger && !clientTrigger.dataset.bound) {
    clientTrigger.dataset.bound = '1';
    clientTrigger.addEventListener('click', () => {
      const currentDisplay = clientSearchCombo?.dataset.selectedDisplay || '';
      clientDraftQuery = clientSearchCombo && clientSearchCombo.value !== currentDisplay ? clientSearchCombo.value : '';
      toggleClient();
      if (!clientPanel?.hidden) {
        if (clientSearchCombo) clientSearchCombo.value = clientDraftQuery;
        applyClientQuery(clientDraftQuery);
      }
    });
  }
  if (themeTrigger && !themeTrigger.dataset.bound) {
    themeTrigger.dataset.bound = '1';
    themeTrigger.addEventListener('click', (event) => {
      event.preventDefault();
      toggleTheme();
    });
  }
  document.querySelectorAll('.v196-theme-quick').forEach(btn => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      applyCheckedTheme(btn.dataset.themeKey || 'sage');
      toggleTheme(false);
    });
  });
  if (clientSearchCombo && !clientSearchCombo.dataset.bound) {
    clientSearchCombo.dataset.bound = '1';
    clientSearchCombo.addEventListener('input', () => {
      const currentDisplay = clientSearchCombo.dataset.selectedDisplay || '';
      clientDraftQuery = clientSearchCombo.value === currentDisplay ? '' : clientSearchCombo.value;
      if (!clientPanel?.hidden) {
        applyClientQuery(clientDraftQuery);
      }
    });
    clientSearchCombo.addEventListener('blur', () => {
      if (clientPanel?.hidden) {
        syncClientInput({ open: false });
      }
    });
  }
  if (staffDone && !staffDone.dataset.bound) {
    staffDone.dataset.bound = '1';
    staffDone.addEventListener('click', () => {
      syncStaffPreview();
      syncStaffInput();
      toggleStaff(false);
    });
  }
  if (staffCancel && !staffCancel.dataset.bound) {
    staffCancel.dataset.bound = '1';
    staffCancel.addEventListener('click', () => toggleStaff(false, { revert: true }));
  }
  if (staffClose && !staffClose.dataset.bound) {
    staffClose.dataset.bound = '1';
    staffClose.addEventListener('click', () => toggleStaff(false, { revert: true }));
  }
  if (clientDone && !clientDone.dataset.bound) {
    clientDone.dataset.bound = '1';
    clientDone.addEventListener('click', () => toggleClient(false));
  }
  if (clientCancel && !clientCancel.dataset.bound) {
    clientCancel.dataset.bound = '1';
    clientCancel.addEventListener('click', () => toggleClient(false, { revert: true }));
  }
  document.querySelectorAll('#shift-form input[name="employeeIds"]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', () => {
      syncStaffPreview();
    });
  });
  document.querySelectorAll('#shift-form input[name="clientId"]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', () => {
      syncClientInput({ open: !clientPanel?.hidden });
    });
  });
  document.querySelectorAll('#shift-form input[name="theme"]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('change', () => {
      applyCheckedTheme(el.value);
      toggleTheme(false);
    });
  });
  document.querySelectorAll('#shift-form [name="date"], #shift-form [name="start"], #shift-form [name="end"]').forEach(el => {
    if (el.dataset.boundHours) return;
    el.dataset.boundHours = '1';
    el.addEventListener('change', syncHours);
    el.addEventListener('input', syncHours);
  });
  document.querySelectorAll('.picker-shell').forEach(shell => {
    if (shell.dataset.boundPicker) return;
    shell.dataset.boundPicker = '1';
    const input = shell.querySelector('.native-picker-input');
    const visual = shell.querySelector('.picker-visual');
    if (!input || !visual) return;
    visual.addEventListener('click', () => {
      if (typeof input.showPicker === 'function') input.showPicker();
      else { input.focus(); input.click(); }
    });
  });
  syncHours();
  syncPickerDisplays();
  syncStaffInput({ open: false });
  syncStaffPreview();
  syncClientInput({ open: false });
  syncThemeInput();
  if (state.previewStaffOpen) toggleStaff(true);
  if (state.previewClientOpen) toggleClient(true);
  if (state.previewThemeOpen) toggleTheme(true);
  bindLiveClock();
  const threadSearch = document.getElementById('thread-search');
  if (threadSearch && !threadSearch.dataset.bound) {
    threadSearch.dataset.bound = '1';
    threadSearch.addEventListener('input', () => {
      const q = threadSearch.value.trim().toLowerCase();
      document.querySelectorAll('.modern-thread-list .thread-row').forEach(card => {
        const hay = card.textContent.toLowerCase();
        card.style.display = !q || hay.includes(q) ? '' : 'none';
      });
    });
  }
  const clientSearch = document.getElementById('client-search');
  if (clientSearch && !clientSearch.dataset.bound) {
    clientSearch.dataset.bound = '1';
    clientSearch.addEventListener('input', () => {
      const q = clientSearch.value.trim().toLowerCase();
      document.querySelectorAll('.modern-client-card').forEach(card => {
        const hay = card.textContent.toLowerCase();
        card.style.display = !q || hay.includes(q) ? '' : 'none';
      });
    });
  }
  const teamSearch = document.getElementById('team-search');
  if (teamSearch && !teamSearch.dataset.bound) {
    teamSearch.dataset.bound = '1';
    teamSearch.addEventListener('input', () => {
      const q = teamSearch.value.trim().toLowerCase();
      document.querySelectorAll('.v224-team-card').forEach(card => {
        const hay = card.textContent.toLowerCase();
        card.style.display = !q || hay.includes(q) ? '' : 'none';
      });
    });
  }
}

// URL preview routing
(function applyPreviewFromQuery() {
  const raw = globalThis.__EARTHROSTER_QUERY || globalThis.location?.search || '';
  const params = new URLSearchParams(raw.startsWith('?') ? raw : `?${raw}`);
  const tab = params.get('tab');
  const preview = params.get('preview');
  if (tab) state.activeTab = tab;
  if (preview === 'calendar-admin' && !currentUser()) { state.currentUserId = 'u1'; state.activeTab = 'roster'; state.rosterDate = todayISO(); state.rosterWeekAnchor = todayISO(); }
  if (preview === 'calendar-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'roster'; state.rosterDate = todayISO(); state.rosterWeekAnchor = todayISO(); }
  if (preview === 'staffdone' && !currentUser()) { state.currentUserId = 'u1'; state.activeTab = 'roster'; }
  if (preview === 'home-admin' && !currentUser()) { state.currentUserId = 'u1'; state.activeTab = 'home'; state.rosterDate = todayISO(); state.rosterWeekAnchor = todayISO(); }
  if (preview === 'home-employee' && !currentUser()) { const nextShift = state.shifts.find(s => s.employeeIds.includes('u2')) || state.shifts[0]; state.currentUserId = 'u2'; state.activeTab = 'home'; state.rosterDate = nextShift?.date || todayISO(); state.rosterWeekAnchor = state.rosterDate; }
  if (preview === 'menu-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'home'; state.showMoreMenu = true; }
  if (preview === 'chat-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'inbox'; state.selectedThreadId = 'dm-u1-u2'; state.mobileThreadOpen = true; }
  if (preview === 'chat-admin' && !currentUser()) { state.currentUserId = 'u1'; state.activeTab = 'inbox'; state.selectedThreadId = 'team-all'; }
  if (preview === 'chat-starter-admin' && !currentUser()) { state.currentUserId = 'u1'; state.activeTab = 'inbox'; state.selectedThreadId = 'team-all'; state.showChatStarter = true; }
  if (preview === 'chat-starter-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'inbox'; state.selectedThreadId = 'dm-u1-u2'; state.showChatStarter = true; }
  if (preview === 'attach-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'inbox'; state.selectedThreadId = 'dm-u1-u2'; state.mobileThreadOpen = true; state.showAttachmentSheet = true; state.composerAttachments = [{name:'Roster-photo.jpg'}]; }
  if (preview === 'clock-employee' && !currentUser()) { state.currentUserId = 'u2'; state.activeTab = 'clock'; state.rosterDate = todayISO(); }
  if (preview === 'clock-employee-shift' && !currentUser()) { const nextShift = state.shifts.find(s => s.employeeIds.includes('u2')) || state.shifts[0]; state.currentUserId = 'u2'; state.activeTab = 'clock'; state.rosterDate = nextShift?.date || todayISO(); state.rosterWeekAnchor = state.rosterDate; }
  saveState();
  render();
})();
if (state.currentUserId) { try { history.replaceState({}, document.title, location.pathname); } catch (e) {} }

window.addEventListener('storage', function (event) {
  if (event.key && event.key !== STORAGE_KEY) return;
  state = PREVIEW_MODE ? buildPreviewState() : loadState();
  render();
});

if (REMOTE_SYNC_ENABLED) {
  window.addEventListener('focus', () => { pullRemoteState({ render: true }); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullRemoteState({ render: true });
  });
  setTimeout(() => { pullRemoteState({ render: true }); }, 120);
}


/* v140 app-like interaction hardening */
(function appLikeInteractionHardening() {
  if (window.__earthRosterInteractionHardening) return;
  window.__earthRosterInteractionHardening = true;
  const passiveFalse = { passive: false };
  const preventIfCancelable = (event) => {
    if (event && event.cancelable) event.preventDefault();
  };

  document.documentElement.style.overscrollBehaviorX = 'none';
  document.documentElement.style.overflowX = 'hidden';
  document.body.style.overscrollBehaviorX = 'none';
  document.body.style.overflowX = 'hidden';
  document.body.style.touchAction = 'pan-y';

  document.addEventListener('touchstart', function (event) {
    if ((event.touches && event.touches.length > 1) || (typeof event.scale === 'number' && event.scale !== 1)) {
      preventIfCancelable(event);
    }
  }, passiveFalse);

  document.addEventListener('touchmove', function (event) {
    if ((event.touches && event.touches.length > 1) || (typeof event.scale === 'number' && event.scale !== 1)) {
      preventIfCancelable(event);
    }
  }, passiveFalse);

  window.addEventListener('wheel', function (event) {
    if (event.ctrlKey) preventIfCancelable(event);
  }, passiveFalse);

  window.addEventListener('keydown', function (event) {
    const key = event.key;
    if ((event.ctrlKey || event.metaKey) && ['+', '=', '-', '_', '0'].includes(key)) {
      preventIfCancelable(event);
    }
  }, passiveFalse);
})();;
