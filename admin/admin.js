// =============================================================================
// glug admin: the /admin pages (analytics step 3 of 3)
// =============================================================================
//
// One page for Adit and Sadhana. It signs in with a phone code through
// supabase-js (the session is kept under the storage key "glug-admin") and then
// talks to ONE server, the admin-dashboard Edge Function in glug-app. Its
// contract is glug-app's supabase/functions/admin-dashboard/types.ts, and
// docs/architecture/ADMIN_DASHBOARD.md defines every figure. Two kinds of
// percentage arrive: the admin part's shares are fractions (0.6667) and the
// sheet part's percentages are 0 to 100 (66.7). Both show as "66.7%".
//
// SAFETY: every string from the API (names, report details, comment bodies,
// venue and wine names, typed food pairings, event props) reaches the page through el()
// and add() below, which only ever create elements and text nodes. Nothing in
// this file assigns innerHTML or parses HTML. Chart labels are canvas data.
//
// LOCAL FIXTURE MODE: on localhost or 127.0.0.1 with ?fixture=1 the page skips
// sign-in and answers every action from admin/fixture.json, which is
// gitignored and never deployed.

import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config.js';

const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/admin-dashboard`;
const FIXTURE = ['localhost', '127.0.0.1'].includes(location.hostname) &&
  new URLSearchParams(location.search).get('fixture') === '1';
const NA = 'n/a';
const EVENTS_PENDING = 'Starts with app version 1.0.1.';
const NO_BUILD_EVENTS = 'No events from these builds yet.';
const BUILDS_STORE = 'glug-admin-builds'; // localStorage: the Builds choice, kept per browser
const TZ = 'America/New_York';

// The views, in nav order. `data` says which answer a view is drawn from.
const VIEWS = [
  { id: 'reports', label: 'Reports', data: 'reports', render: viewReports },
  { id: 'overview', label: 'Overview', data: 'metrics', render: viewOverview },
  { id: 'investors', label: 'Investors', data: 'metrics', render: viewInvestors },
  { id: 'growth', label: 'Growth', data: 'metrics', render: viewGrowth },
  { id: 'engagement', label: 'Engagement', data: 'metrics', render: viewEngagement },
  { id: 'events', label: 'Events', data: 'events', render: viewEvents },
  { id: 'retention', label: 'Retention', data: 'metrics', render: viewRetention },
  { id: 'restaurants', label: 'Restaurants', data: 'metrics', render: viewRestaurants },
  { id: 'scans', label: 'Scans', data: 'metrics', render: viewScans },
  { id: 'catalog', label: 'Catalog', data: 'metrics', render: viewCatalog },
  { id: 'logging', label: 'Glugs and taste', data: 'metrics', render: viewLogging },
  { id: 'testers', label: 'Testers', data: 'metrics', render: viewTesters },
  { id: 'feedback', label: 'Feedback', data: null, render: viewFeedback },
];
const DEFAULT_VIEW = 'overview';

const state = {
  me: null,
  includeTest: false, // the "Hide test accounts" switch is on by default
  builds: savedBuilds(), // "release" (store builds), "all" or picked build keys
  metrics: null,
  metricsBuilds: null, // the builds choice the loaded metrics answer
  metricsTest: null, // the include_test the loaded metrics answer was asked with
  metricsBusy: false,
  metricsError: null,
  reports: null,
  reportsBusy: false,
  reportsError: null,
  reportsNotice: null,
  reportsFilter: 'open',
  reportsOpen: new Set(), // the ids of the reports opened to their evidence and actions
  reportsTest: null, // the include_test the loaded reports answer was asked with
  reportsSaving: new Map(), // report id -> 'close' or 'review' while that answer is awaited
  drafts: new Map(), // what is typed or ticked in a report's Close form, drawn again into every redraw (see closeForm)
  confirms: new Map(), // row key -> { kind, panel }: the confirm open in that row, put back as it stands into every redraw
  photoFails: new Map(), // report id -> { text, retry }: why its evidence photo is not shown, said again on every redraw
  avatars: null, // the `avatars` answer: the new profile photos, under Reports
  avatarsBusy: false,
  avatarsError: null,
  events: eventsChoices(), // the Events view's mode and filters, kept while signed in
  view: DEFAULT_VIEW,
  home: DEFAULT_VIEW, // the view of an address that names none: Reports when one was open at the sign-in (see settleHome)
  homeOpen: false, // true from the sign-in until the first answer to the reports read, or until a view is chosen
  ranges: new Map(), // chart id -> '7' | '30' | '90' | 'all', kept across refreshes
  tables: new Map(), // table id -> { key, dir, query }, kept across refreshes
};
let metricsSeq = 0;
let reportsSeq = 0;
let avatarsSeq = 0;

let root = null;
let sb = null; // the supabase-js client (none in fixture mode)
let shell = {}; // the live nodes of the signed-in page

// ── DOM: the only way anything reaches the page ─────────────────────────────

/** createElement with attributes, listeners (onclick: fn) and children.
 *  Strings become text nodes, never markup. */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  return add(node, children);
}

function add(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function clear(node) {
  while (node.firstChild) node.firstChild.remove();
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

const cls = (...names) => names.filter(Boolean).join(' ') || null;

// ── Formatting ──────────────────────────────────────────────────────────────

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const intFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function int(v) {
  return isNum(v) ? intFormat.format(v) : NA;
}

function dec(v, digits = 2) {
  return isNum(v) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(v) : NA;
}

/** An admin share, a fraction in [0, 1]. */
function share(v) {
  return isNum(v) ? `${(v * 100).toFixed(1)}%` : NA;
}

/** A sheet percentage, already 0 to 100. */
function pct(v) {
  return isNum(v) ? `${v.toFixed(1)}%` : NA;
}

function money(v) {
  return isNum(v) ? `$${dec(v, 2)}` : NA;
}

function signed(v, digits = 0) {
  if (!isNum(v)) return NA;
  const text = Math.abs(v).toFixed(digits);
  return v > 0 ? `+${text}` : v < 0 ? `−${text}` : text;
}

function plural(n, one, many) {
  return `${int(n)} ${n === 1 ? one : many}`;
}

function hours(v) {
  return isNum(v) ? `${dec(v, 1)} ${v === 1 ? 'hour' : 'hours'}` : NA;
}

function duration(seconds) {
  if (!isNum(seconds)) return NA;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return m > 0 ? `${m} min ${s} s` : `${s} s`;
}

function ms(v) {
  if (!isNum(v)) return NA;
  return v >= 1000 ? `${dec(v / 1000, 1)} s` : `${int(v)} ms`;
}

function ageText(h) {
  if (!isNum(h)) return NA;
  if (h < 1) return 'less than an hour ago';
  if (h < 48) {
    const n = Math.floor(h);
    return `${n} ${n === 1 ? 'hour' : 'hours'} ago`;
  }
  return `${Math.floor(h / 24)} days ago`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A New York calendar date "2026-10-27" as "Oct 27". */
function day(d) {
  const m = typeof d === 'string' ? ISO_DAY.exec(d) : null;
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}` : NA;
}

function dayYear(d) {
  const m = typeof d === 'string' ? ISO_DAY.exec(d) : null;
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : NA;
}

/** The server's window and note strings carry ISO dates; show them like the rest. */
function prettyDates(text) {
  return String(text ?? '').replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => day(d));
}

const stampFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const stampZoneFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

const dateYearFormat = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' });

/** An ISO instant's New York date with its year: "Mar 23, 2027". */
function dateYear(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? dateYearFormat.format(t) : NA;
}

/** An ISO instant in New York time, the time zone of every date the server sends. */
function stamp(iso, withZone = false) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return NA;
  return (withZone ? stampZoneFormat : stampFormat).format(new Date(t));
}

const stampYearFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

/** The same with its year and zone, for a time that is read again a year later or given to someone outside Glug. */
function stampYear(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? stampYearFormat.format(t) : NA;
}

function addDays(d, n) {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

function mondayOf(d) {
  const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
  return addDays(d, -((weekday + 6) % 7));
}

// ── The server ──────────────────────────────────────────────────────────────

class ApiError extends Error {
  constructor(status, code, body = null) {
    super(`${code} (${status})`);
    this.status = status;
    this.code = code;
    this.body = body; // the refusal's own fields (delete_account's evidence_kept)
  }
}

/** Thrown after a 401 has signed the page out, so callers stop quietly. */
class SignedOut extends Error {}

function errorText(e) {
  if (!(e instanceof ApiError)) return 'an error in the page';
  if (e.status === 0) return 'no connection';
  return `${e.code}, ${e.status}`;
}

/** POST one action. Exactly three headers: the token, the anon key and the
 *  content type. A custom header would fail the function's CORS preflight. */
async function call(body) {
  if (FIXTURE) return fixtureCall(body);
  const { data } = await sb.auth.getSession(); // refreshes the token when it is about to run out
  const token = data?.session?.access_token;
  if (!token) {
    await endSession('Sign in to continue.');
    throw new SignedOut();
  }
  let res;
  try {
    res = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network_error');
  }
  if (res.status === 401) {
    await endSession('Your session ended. Sign in again.');
    throw new SignedOut();
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) throw new ApiError(res.status, typeof json?.error === 'string' ? json.error : 'server_error', json);
  if (json === null || typeof json !== 'object') throw new ApiError(res.status, 'bad_answer');
  return json;
}

// ── Local fixture mode ──────────────────────────────────────────────────────

let fixture = null;

/** Answers like the function, from admin/fixture.json, so every view and the
 *  review buttons can be checked without a login. */
async function fixtureCall(body) {
  console.debug('[fixture]', JSON.stringify(body)); // what the function would have been sent
  if (!fixture) {
    const res = await fetch(new URL('./fixture.json', import.meta.url), { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, 'fixture_missing');
    fixture = await res.json();
  }
  const copy = (v) => structuredClone(v);
  switch (body.action) {
    case 'whoami':
      return copy(fixture.whoami);
    case 'metrics':
      return fixtureMetrics(body);
    case 'reports': {
      const all = fixture.reports.reports.filter((r) => body.include_test === true || r.from_test_account !== true);
      const open = all.filter((r) => r.reviewed_at === null);
      const filter = body.filter ?? 'open';
      return {
        filter,
        reports: (filter === 'all' ? all : open).map(fixtureReportOut),
        truncated: fixture.reports.truncated === true,
        open_count: open.length,
        overdue_count: open.filter((r) => r.overdue).length,
      };
    }
    case 'review_report': {
      const row = fixture.reports.reports.find((r) => r.id === body.report_id);
      if (!row) throw new ApiError(404, 'report_not_found');
      row.reviewed_at = body.reviewed ? new Date().toISOString() : null;
      row.reviewer_name = body.reviewed ? fixture.whoami.display_name : null;
      row.overdue = !body.reviewed && row.age_hours > 24;
      return { report: fixtureReportOut(row) };
    }
    case 'events':
      return fixtureEvents(body);
    case 'takedown':
      return fixtureTakedown(body);
    case 'close_report':
      return fixtureCloseReport(body);
    case 'legal_hold':
      return fixtureLegalHold(body);
    case 'delete_account':
      return fixtureDeleteAccount(body);
    case 'avatars':
      return fixtureAvatars(body);
    default:
      throw new ApiError(400, 'unknown_action');
  }
}

// The moderation actions (glug-app fix series S3) over fixture.json's `moderation` block:
//   gone         "kind:target id" pairs a takedown answers 404 not_found for, from the start
//   collections  the collection ids that exist (any other typed id is not found)
//   objectStays  accounts whose first remove_avatar clears the photo but keeps its file (object_removed false,
//                queued true); a second one deletes the file (object_removed true)
//   refused      accounts delete_account refuses with 403 refused (an admin's, the caller's own)
//   sweepFails   accounts whose delete answers swept: false
//   blocked      accounts that are blocked from the start; block_account and unblock_account move an account in and out
//   photos       { user id: [removed, left] }, what delete_account's sweep answers
// delete_account answers 409 evidence_kept from the reports themselves, as admin_delete_account does: while a report
// marked illegal imagery about the account keeps its evidence.
// A report's `evidence_photo` and `evidence_thumb` (fixture only: the photo's copy and its thumbnail's, the second
// null for a photo from before the thumbnails) are paths that each answer signs afresh as ?token=..., as the function
// signs two-minute links on every reports, review_report and close_report answer (admin-dashboard v28).
// A report's `target_account` is what marking it illegal imagery keeps about the account (TargetAccount); like the function,
// the fixture sends it only once the report is marked. Its rows hold every last_sign_in_ip_from and lookup, invented.
// `avatars` rows carry a path, a thumb_path (or null) and hours_ago instead of a url, a thumb_url and changed_at; the
// thumb_url is signed afresh on every answer too (an hour long in the function).
let fixtureMod = null;

function fixtureModeration() {
  if (!fixtureMod) {
    const m = fixture.moderation ?? {};
    fixtureMod = {
      gone: new Set(m.gone ?? []),
      collections: new Set(m.collections ?? []),
      objectStays: new Set(m.objectStays ?? []),
      refused: new Set(m.refused ?? []),
      sweepFails: new Set(m.sweepFails ?? []),
      blocked: new Set(m.blocked ?? []),
      photos: m.photos ?? {},
      deleted: new Set(),
    };
  }
  return fixtureMod;
}

function fixtureReportOut(row) {
  const out = structuredClone(row);
  out.legal_hold_at = row.legal_hold_at ?? null;
  out.evidence_kept_until = fixtureKeptUntil(row);
  const mod = fixtureModeration();
  const account = reportAccount(row);
  out.target_blocked = account === null || mod.deleted.has(account) ? null : mod.blocked.has(account);
  out.target_account = row.illegal_imagery === true && row.evidence_purged !== true ? row.target_account ?? null : null;
  delete out.evidence_photo;
  delete out.evidence_thumb;
  const hasCopy = typeof row.evidence_photo === 'string' && row.evidence_purged !== true; // the thumbnail's copy goes with the photo's
  out.evidence_photo_url = hasCopy ? fixtureSigned(row.evidence_photo) : null;
  out.evidence_thumb_url = hasCopy && typeof row.evidence_thumb === 'string' ? fixtureSigned(row.evidence_thumb) : null;
  return out;
}

/** A fixture path as the function's signed link: this page's own origin for a local path, and a new token each time. */
const fixtureSigned = (path) => `${path.startsWith('/') ? location.origin : ''}${path}?token=${crypto.randomUUID()}`;

/** glug-app's evidenceKeptUntil (_shared/reportEvidence.ts): null while the report is open, held, purged or holds no
 *  evidence; else its last close plus 90 days, or plus 13 calendar months (the day held to the month's end) for
 *  illegal imagery. */
function fixtureKeptUntil(row) {
  if (row.reviewed_at === null || row.evidence_purged === true || !row.evidence || typeof row.legal_hold_at === 'string') return null;
  const closed = new Date(Date.parse(row.reviewed_at));
  if (!Number.isFinite(closed.getTime())) return null;
  if (row.illegal_imagery !== true) return new Date(closed.getTime() + 90 * DAY_MS).toISOString();
  const out = new Date(Date.UTC(closed.getUTCFullYear(), closed.getUTCMonth() + 13, 1, closed.getUTCHours(), closed.getUTCMinutes(),
    closed.getUTCSeconds(), closed.getUTCMilliseconds()));
  out.setUTCDate(Math.min(closed.getUTCDate(), new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate()));
  return out.toISOString();
}

function fixtureLegalHold(b) {
  if (typeof b.report_id !== 'string' || !UUID_RE.test(b.report_id)) throw new ApiError(400, 'invalid_report_id');
  if (typeof b.hold !== 'boolean') throw new ApiError(400, 'invalid_hold');
  if (!fixtureNoteOk(b.note)) throw new ApiError(400, 'invalid_note');
  const row = fixture.reports.reports.find((r) => r.id === b.report_id);
  if (!row) throw new ApiError(404, 'report_not_found');
  row.legal_hold_at = b.hold ? row.legal_hold_at ?? new Date().toISOString() : null; // a hold set again keeps its first time, as admin_takedown does
  return { report: fixtureReportOut(row) };
}

const fixtureNoteOk = (v) => v === undefined || v === null || (typeof v === 'string' && v.length <= NOTE_MAX);

function fixtureUsers() {
  const ids = new Set();
  for (const p of fixture.people ?? []) if (typeof p?.userId === 'string') ids.add(p.userId);
  for (const r of fixture.reports.reports) for (const k of ['user_id', 'author_id']) if (r.target_ids?.[k]) ids.add(r.target_ids[k]);
  for (const a of fixture.avatars ?? []) ids.add(a.user_id);
  return ids;
}

function fixtureTakedown(b) {
  if (typeof b.kind !== 'string' || !TAKEDOWN_KINDS.includes(b.kind)) throw new ApiError(400, 'invalid_kind');
  if (typeof b.target_id !== 'string' || !UUID_RE.test(b.target_id)) throw new ApiError(400, 'invalid_target_id');
  if (b.report_id !== undefined && (typeof b.report_id !== 'string' || !UUID_RE.test(b.report_id))) throw new ApiError(400, 'invalid_report_id');
  if (!fixtureNoteOk(b.note)) throw new ApiError(400, 'invalid_note');
  if (b.kind === 'rename_collection' && !(typeof b.value === 'string' && b.value.trim().length >= 1 && b.value.trim().length <= NAME_MAX)) {
    throw new ApiError(400, 'invalid_value');
  }
  const mod = fixtureModeration();
  const reports = fixture.reports.reports;
  const person = () => fixtureUsers().has(b.target_id) && !mod.deleted.has(b.target_id);
  const exists = {
    delete_comment: () => reports.some((r) => r.target_ids?.comment_id === b.target_id),
    clear_log_text: () => reports.some((r) => r.target_ids?.log_id === b.target_id),
    rename_collection: () => mod.collections.has(b.target_id),
    hide_collection: () => mod.collections.has(b.target_id),
    remove_avatar: person,
    reset_name: person,
    block_account: person,
    unblock_account: person,
  }[b.kind];
  const key = `${b.kind}:${b.target_id}`;
  // a second remove_avatar on a cleared photo whose file stayed deletes the queued file (admin-dashboard v18)
  if (b.kind === 'remove_avatar' && mod.gone.has(key) && mod.objectStays.has(b.target_id)) {
    mod.objectStays.delete(b.target_id);
    return { result: 'done', object_removed: true };
  }
  if (mod.gone.has(key) || !exists()) throw new ApiError(404, 'not_found');
  if (b.kind === 'block_account' || b.kind === 'unblock_account') {
    if (mod.refused.has(b.target_id)) throw new ApiError(403, 'refused');
    if (b.kind === 'block_account') mod.blocked.add(b.target_id);
    else mod.blocked.delete(b.target_id);
    return { result: 'done' };
  }
  // a deleted comment and a removed photo are gone after one takedown; the others can run again
  if (b.kind === 'delete_comment' || b.kind === 'remove_avatar') mod.gone.add(key);
  if (b.kind === 'remove_avatar') return mod.objectStays.has(b.target_id) ? { result: 'done', object_removed: false, queued: true } : { result: 'done', object_removed: true };
  return { result: 'done' };
}

function fixtureCloseReport(b) {
  if (typeof b.report_id !== 'string' || !UUID_RE.test(b.report_id)) throw new ApiError(400, 'invalid_report_id');
  if (!fixtureNoteOk(b.note)) throw new ApiError(400, 'invalid_note');
  if (b.illegal !== undefined && typeof b.illegal !== 'boolean') throw new ApiError(400, 'invalid_illegal');
  const row = fixture.reports.reports.find((r) => r.id === b.report_id);
  if (!row) throw new ApiError(404, 'report_not_found');
  if (b.illegal === true) {
    row.illegal_imagery = true;
    if (row.target_account) row.target_account.taken_at ??= new Date().toISOString();
  }
  row.reviewed_at = new Date().toISOString();
  row.reviewer_name = fixture.whoami.display_name;
  row.review_note = typeof b.note === 'string' && b.note.trim() ? b.note.trim() : null;
  row.overdue = false;
  return { report: fixtureReportOut(row) };
}

function fixtureDeleteAccount(b) {
  if (typeof b.user_id !== 'string' || !UUID_RE.test(b.user_id)) throw new ApiError(400, 'invalid_user_id');
  if (!fixtureNoteOk(b.note)) throw new ApiError(400, 'invalid_note');
  const mod = fixtureModeration();
  if (mod.refused.has(b.user_id)) throw new ApiError(403, 'refused');
  if (mod.deleted.has(b.user_id) || !fixtureUsers().has(b.user_id)) throw new ApiError(404, 'not_found');
  const keeping = fixture.reports.reports.filter((r) => r.illegal_imagery === true && r.evidence && r.evidence_purged !== true &&
    (r.target_ids?.user_id === b.user_id || r.target_ids?.author_id === b.user_id));
  if (keeping.length > 0) {
    const closed = keeping.filter((r) => r.reviewed_at !== null).sort((x, y) => Date.parse(y.reviewed_at) - Date.parse(x.reviewed_at));
    throw new ApiError(409, 'evidence_kept', {
      error: 'evidence_kept',
      kept_until: closed.length > 0 ? fixtureKeptUntil({ ...closed[0], legal_hold_at: null }) : null,
      held: keeping.some((r) => typeof r.legal_hold_at === 'string'),
      open: closed.length < keeping.length,
    });
  }
  mod.deleted.add(b.user_id);
  if (mod.sweepFails.has(b.user_id)) return { result: 'done', photos_removed: 0, photos_left: 0, swept: false };
  const [removed, left] = Array.isArray(mod.photos[b.user_id]) ? mod.photos[b.user_id] : [0, 0];
  return { result: 'done', photos_removed: removed, photos_left: left };
}

function fixtureAvatars(b) {
  const days = b.days === undefined ? 30 : b.days;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, 'invalid_days');
  const mod = fixtureModeration();
  const now = Date.now();
  const avatars = (fixture.avatars ?? [])
    .filter((a) => a.hours_ago <= days * 24 && !mod.gone.has(`remove_avatar:${a.user_id}`) && !mod.deleted.has(a.user_id))
    .sort((x, y) => x.hours_ago - y.hours_ago)
    .map((a) => ({
      user_id: a.user_id,
      display_name: a.display_name,
      url: `${a.path.startsWith('/') ? location.origin : ''}${a.path}`,
      thumb_url: typeof a.thumb_path === 'string' ? fixtureSigned(a.thumb_path) : null,
      changed_at: new Date(now - a.hours_ago * 3600000).toISOString(),
      is_test: a.is_test === true,
    }));
  return { days, avatars };
}

// The events action over fixture.events. `rows` are in the table at load; each
// live poll (a call with after_id) lets the next batch of `later` arrive, one of
// them holding a row whose id is lower than ids already shown (the late commit
// that section 6.2 polls with an overlap for). Every time moves by whole seconds
// so the newest row arrived at load. A query the function would refuse, and a
// cursor this fixture did not hand out, are a 400 like the function's.
let fixtureEventRows = null;
let fixtureLater = [];
let fixtureShift = 0;
const fixtureCursors = new Set();

function fixtureEventsInit() {
  if (fixtureEventRows) return;
  fixtureShift = Math.round((Date.now() - Math.max(...fixture.events.rows.map((r) => eventMs(r.received_at)))) / 1000) * 1000;
  const move = (r) => ({ ...r, occurred_at: shiftStamp(r.occurred_at, fixtureShift), received_at: shiftStamp(r.received_at, fixtureShift) });
  fixtureEventRows = fixture.events.rows.map(move);
  fixtureLater = fixture.events.later.map((batch) => batch.map(move));
}

function fixtureEvents(b) {
  fixtureEventsInit();
  const list = fixtureBuilds(b.include_test === true);
  if (!fixtureEventsQueryOk(b) || (list && !fixtureBuildsOk(b.builds))) throw new ApiError(400, 'invalid_events_query');
  if (b.mode === 'live' && b.after_id !== undefined && fixtureLater.length > 0) fixtureEventRows.push(...fixtureLater.shift());

  const micros = (s) => eventMs(s) * 1000 + Number((/\.\d{3}(\d*)/.exec(s)?.[1] ?? '').padEnd(3, '0'));
  const choice = list ? b.builds ?? 'release' : 'all';
  let rows = fixtureEventRows.filter((r) => (b.include_test === true || !r.user.test) &&
    (!b.names || b.names.includes(r.name)) && (!b.user_id || r.user.id === b.user_id.toLowerCase()) &&
    fixtureInBuilds(r, choice));
  let next = null;
  if (b.mode === 'live') {
    rows = rows.filter((r) => b.after_id === undefined || r.id > b.after_id)
      .sort((x, y) => y.id - x.id)
      .slice(0, b.after_id === undefined ? 100 : 200);
  } else {
    const from = Date.parse(b.from) * 1000;
    const to = Date.parse(b.to) * 1000;
    const c = b.before && { at: micros(b.before.occurred_at), id: b.before.id };
    rows = rows.filter((r) => {
      const at = micros(r.occurred_at);
      return at >= from && at < to && (!c || at < c.at || (at === c.at && r.id < c.id));
    }).sort((x, y) => micros(y.occurred_at) - micros(x.occurred_at) || y.id - x.id);
    if (rows.length > 200) {
      rows = rows.slice(0, 200);
      next = { occurred_at: rows[199].occurred_at, id: rows[199].id };
      fixtureCursors.add(`${next.occurred_at}|${next.id}`);
    }
  }
  const since = (Date.now() - 30 * DAY_MS) * 1000;
  const recent = fixtureEventRows.filter((r) => micros(r.occurred_at) >= since);
  const people = new Map();
  for (const r of recent) if (b.include_test === true || !r.user.test) people.set(r.user.id, r.user);
  const out = {
    rows,
    next,
    latest_id: rows.length > 0 ? Math.max(...rows.map((r) => r.id)) : null,
    names: [...new Set(recent.map((r) => r.name))].sort(),
    people: [...people.values()].sort((x, y) => (x.display_name === null) - (y.display_name === null) ||
      (x.display_name ?? '').localeCompare(y.display_name ?? '', 'en', { sensitivity: 'base' }) || (x.id < y.id ? -1 : 1)),
  };
  if (list) out.builds = fixtureBuildsOut(list);
  return structuredClone(out);
}

// The builds scope. fixture.json's `builds` (and `buildsWithTest`, for include_test) is the
// list a server that knows builds sends; without one, the fixture is a server from before
// builds: it ignores the key and sends no list. A row's build is the listed one with its
// platform, version, build, channel and commit.

function fixtureBuilds(includeTest) {
  const list = includeTest ? fixture.buildsWithTest ?? fixture.builds : fixture.builds;
  return Array.isArray(list) ? list : null;
}

/** What a server would refuse: anything but "release", "all" or a list of one or more keys. */
function fixtureBuildsOk(v) {
  return v === undefined || v === 'release' || v === 'all' ||
    (Array.isArray(v) && v.length > 0 && v.every((k) => typeof k === 'string' && k !== ''));
}

function fixtureInBuilds(r, choice) {
  if (choice === 'all') return true;
  if (choice === 'release') return r.channel === 'release';
  const b = (fixture.buildsWithTest ?? fixture.builds).find((x) =>
    ['platform', 'app_version', 'build', 'channel', 'commit'].every((k) => x?.[k] === r[k]));
  return b !== undefined && choice.includes(b.key);
}

/** The list with its times moved like the event rows'. An entry that is not a build passes as it is. */
function fixtureBuildsOut(list) {
  return list.map((x) => (x !== null && typeof x === 'object'
    ? { ...x, first_seen: shiftStamp(x.first_seen, fixtureShift), last_seen: shiftStamp(x.last_seen, fixtureShift) }
    : x));
}

/** metrics, with the builds list and people when the fixture has them. The event figures
 *  are emptied when no counted row (a v2 row of a user in scope) is in the choice: the figures
 *  stand for every build otherwise, a fixture's shortcut. people leaves out the test accounts
 *  unless include_test, ignores builds and moves lastSeen and lastActiveAt like the event rows'
 *  times; the sentence history keeps its own dates. */
function fixtureMetrics(b) {
  const inc = b.include_test === true;
  const m = structuredClone(inc ? fixture.metricsWithTest ?? fixture.metrics : fixture.metrics);
  const list = fixtureBuilds(inc);
  if (list && !fixtureBuildsOk(b.builds)) throw new ApiError(400, 'invalid_builds');
  fixtureEventsInit();
  const choice = list ? b.builds ?? 'release' : 'all';
  if (!fixtureEventRows.some((r) => r.schema_version !== null && (inc || !r.user.test) && fixtureInBuilds(r, choice))) {
    const a = m.admin;
    a.scope.preferredBasis = 'activity';
    a.engagement.latest.events = { dau: 0, wau: 0, mau: 0, dauMau: null };
    for (const d of a.engagement.daily) d.activeByEvents = 0;
    a.engagement.sessions = { eventRows: 0, sessionsTotal: 0, sessionsMeasured: 0, medianSessionSeconds: null, byWeek: [] };
    a.engagement.screenViews.byScreen = [];
    a.platform.appVersions = { ...a.platform.appVersions, users: 0, byVersion: [] };
    for (const c of a.retention.byEvents) c.weeks = c.weeks.map(() => null);
    a.restaurants.logsFromScan = null;
  }
  if (list) m.builds = fixtureBuildsOut(list);
  if (Array.isArray(fixture.people)) {
    const move = (s) => (typeof s === 'string' ? shiftStamp(s, fixtureShift) : s);
    m.people = structuredClone(fixture.people.filter((p) => inc || p?.isTest !== true))
      .map((p) => (p !== null && typeof p === 'object' ? { ...p, lastSeen: move(p.lastSeen), lastActiveAt: move(p.lastActiveAt) } : p));
  }
  return m;
}

/** What events.ts parseEventsQuery refuses, near enough to catch a bad request here. */
function fixtureEventsQueryOk(b) {
  const NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const time = (v, digits) => typeof v === 'string' && Number.isFinite(eventMs(v)) &&
    new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,${digits}})?)?(Z|[+-]\\d{2}:\\d{2})$`).test(v);
  const count = (v) => Number.isSafeInteger(v) && v >= 0;
  if (b.names !== undefined && !(Array.isArray(b.names) && b.names.length >= 1 && b.names.length <= EVENTS_MAX_NAMES &&
    b.names.every((n) => typeof n === 'string' && n.length <= 64 && NAME.test(n)))) return false;
  if (b.user_id !== undefined && !(typeof b.user_id === 'string' && UUID.test(b.user_id))) return false;
  if (b.include_test !== undefined && typeof b.include_test !== 'boolean') return false;
  if (b.mode === 'live') {
    return b.from === undefined && b.to === undefined && b.before === undefined && (b.after_id === undefined || count(b.after_id));
  }
  if (b.mode !== 'window' || b.after_id !== undefined || !time(b.from, 3) || !time(b.to, 3)) return false;
  const span = Date.parse(b.to) - Date.parse(b.from);
  if (!(span > 0) || span > EVENTS_MAX_DAYS * DAY_MS) return false;
  return b.before === undefined || (typeof b.before === 'object' && b.before !== null && Object.keys(b.before).length === 2 &&
    time(b.before.occurred_at, 6) && count(b.before.id) && fixtureCursors.has(`${b.before.occurred_at}|${b.before.id}`));
}

/** A fixture timestamp ("...T21:14:09.482123+00:00") moved by whole seconds, its fraction and zone kept as written. */
function shiftStamp(s, ms) {
  const head = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.exec(s)?.[0];
  return head ? new Date(Date.parse(`${head}Z`) + ms).toISOString().slice(0, 19) + s.slice(19) : s;
}

// ── Signing in and out ──────────────────────────────────────────────────────

let ending = null;

/** Sign out on this device only (scope "local") and show the sign-in form. */
function endSession(message) {
  if (!ending) {
    ending = (async () => {
      state.me = null;
      try {
        await sb?.auth.signOut({ scope: 'local' });
      } catch {
        // the local session is cleared even when the server cannot be reached
      }
      resetData();
      if (FIXTURE) location.assign(location.pathname);
      else renderSignIn(message);
    })().finally(() => {
      ending = null;
    });
  }
  return ending;
}

function resetData() {
  Object.assign(state, {
    metrics: null, metricsBuilds: null, metricsTest: null, metricsBusy: false, metricsError: null,
    reports: null, reportsBusy: false, reportsError: null, reportsNotice: null, reportsOpen: new Set(),
    reportsTest: null, reportsSaving: new Map(), drafts: new Map(), confirms: new Map(), photoFails: new Map(),
    avatars: null, avatarsBusy: false, avatarsError: null,
    events: eventsChoices(),
  });
  Object.assign(pickers, { names: [], people: [], namesKey: '', peopleKey: '', known: new Map() });
  Object.assign(buildsData, { list: null, test: null, known: new Map(), drawn: '' });
  metricsSeq += 1;
  reportsSeq += 1;
  avatarsSeq += 1;
}

/** A phone number as E.164. US numbers can be typed as they are; any other
 *  country takes its code in the first box, or a full number starting with +. */
function toE164(codeRaw, numberRaw) {
  const typed = numberRaw.trim();
  if (typed.startsWith('+') || typed.startsWith('00')) {
    const digits = typed.replace(/\D/g, '').replace(/^00/, '');
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }
  const code = codeRaw.replace(/\D/g, '');
  let national = typed.replace(/\D/g, '');
  if (!code || !national) return null;
  if (code === '1') {
    if (national.length === 11 && national.startsWith('1')) national = national.slice(1);
    if (national.length !== 10) return null;
  } else {
    national = national.replace(/^0/, ''); // the trunk 0 most countries dial at home
  }
  const all = code + national;
  return all.length >= 8 && all.length <= 15 ? `+${all}` : null;
}

function renderSignIn(message = '') {
  teardown();
  let phone = null;

  const msg = el('p', { class: 'form-msg', role: 'status' });
  const say = (text, isError = false) => {
    msg.textContent = text;
    msg.classList.toggle('is-error', isError);
  };

  const countryCode = el('input', {
    class: 'input', id: 'signin-cc', type: 'text', inputmode: 'tel', autocomplete: 'tel-country-code',
    value: '+1', maxlength: '6', 'aria-label': 'Country code',
  });
  const number = el('input', {
    class: 'input', id: 'signin-phone', type: 'tel', autocomplete: 'tel-national', required: true,
  });
  const sendButton = el('button', { class: 'btn btn-primary', type: 'submit' }, 'Send code');
  const phoneForm = el('form', { class: 'signin-form', novalidate: true },
    el('div', { class: 'field' },
      el('label', { for: 'signin-phone' }, 'Phone number'),
      el('div', { class: 'phone-row' }, countryCode, number),
      el('small', { class: 'hint' }, 'For a number outside the US, change +1 to its country code.'),
    ),
    sendButton,
  );

  const code = el('input', {
    class: 'input code-input', id: 'signin-code', type: 'text', inputmode: 'numeric',
    autocomplete: 'one-time-code', maxlength: '6', required: true,
  });
  const sentTo = el('p', { class: 'hint' });
  const verifyButton = el('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
  const resendButton = el('button', { class: 'link-btn', type: 'button' }, 'Send a new code');
  const backButton = el('button', { class: 'link-btn', type: 'button' }, 'Use a different number');
  const codeForm = el('form', { class: 'signin-form', novalidate: true, hidden: true },
    sentTo,
    el('div', { class: 'field' }, el('label', { for: 'signin-code' }, '6-digit code'), code),
    verifyButton,
    el('div', { class: 'signin-alt' }, resendButton, backButton),
  );

  const busy = (on) => {
    for (const b of [sendButton, verifyButton, resendButton, backButton]) b.disabled = on;
  };

  async function send() {
    const e164 = phone ?? toE164(countryCode.value, number.value);
    if (!e164) {
      say('Enter the whole phone number. For a number outside the US, change +1 to its country code.', true);
      number.focus();
      return;
    }
    busy(true);
    say('Sending the code');
    let error = null;
    try {
      ({ error } = await sb.auth.signInWithOtp({ phone: e164, options: { shouldCreateUser: false } }));
    } catch (e) {
      error = e;
    }
    busy(false);
    if (error) {
      say(`The code was not sent. ${error.message ?? ''}`.trim(), true);
      return;
    }
    phone = e164;
    sentTo.textContent = `A code is on its way to ${e164}.`;
    phoneForm.hidden = true;
    codeForm.hidden = false;
    say('');
    code.value = '';
    code.focus();
  }

  phoneForm.addEventListener('submit', (e) => {
    e.preventDefault();
    phone = null;
    send();
  });
  resendButton.addEventListener('click', send);
  backButton.addEventListener('click', () => {
    phone = null;
    codeForm.hidden = true;
    phoneForm.hidden = false;
    say('');
    number.focus();
  });
  codeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = code.value.replace(/\D/g, '');
    if (token.length !== 6) {
      say('Enter the 6-digit code from the text message.', true);
      code.focus();
      return;
    }
    busy(true);
    say('Checking the code');
    let result;
    try {
      result = await sb.auth.verifyOtp({ phone, token, type: 'sms' });
    } catch (err) {
      result = { data: null, error: err };
    }
    busy(false);
    if (result.error || !result.data?.session) {
      say(`That code did not work. ${result.error?.message ?? ''}`.trim(), true);
      code.select();
      return;
    }
    startDashboard();
  });

  say(message);
  root.append(el('main', { class: 'gate' },
    el('div', { class: 'gate-card' }, el('h1', { class: 'gate-title' }, 'glug admin'), phoneForm, codeForm, msg),
  ));
  number.focus();
}

function renderGate(...children) {
  teardown();
  root.append(el('main', { class: 'gate' },
    el('div', { class: 'gate-card' }, el('h1', { class: 'gate-title' }, 'glug admin'), ...children),
  ));
}

function renderNotAdmin() {
  renderGate(
    el('p', {}, 'This account is not an admin.'),
    el('div', { class: 'gate-actions' },
      el('button', { class: 'btn', type: 'button', onclick: () => endSession('') }, 'Sign out')),
  );
}

async function startDashboard() {
  renderGate(el('p', { class: 'loading' }, 'Loading'));
  let me;
  try {
    me = await call({ action: 'whoami' });
  } catch (e) {
    if (e instanceof SignedOut) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    renderGate(
      el('p', {}, `The admin server did not answer (${errorText(e)}).`),
      el('div', { class: 'gate-actions' },
        el('button', { class: 'btn btn-primary', type: 'button', onclick: startDashboard }, 'Try again'),
        el('button', { class: 'btn', type: 'button', onclick: () => endSession('') }, 'Sign out')),
    );
    return;
  }
  state.me = me;
  state.home = DEFAULT_VIEW;
  state.homeOpen = hashView() === null;
  buildShell();
  route();
  refresh();
}

// ── Loading the data ────────────────────────────────────────────────────────

/** `metrics` reads every table in full, so it runs on load and on Refresh only. */
async function loadMetrics() {
  const seq = ++metricsSeq;
  const includeTest = state.includeTest;
  state.metricsBusy = true;
  state.metricsError = null;
  updateChrome();
  try {
    const builds = buildsParam();
    const answer = await call({ action: 'metrics', include_test: includeTest, builds });
    if (seq !== metricsSeq) return;
    state.metrics = answer;
    state.metricsBuilds = builds;
    state.metricsTest = includeTest;
    syncBuilds(answer, includeTest);
  } catch (e) {
    if (e instanceof SignedOut || seq !== metricsSeq) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    state.metricsError = e;
    // After a flip of "Hide test accounts", figures counted the other way are not kept as these: the view says they did not
    // load. The Builds panel's list goes too when its people were counted the other way (an Events answer may already have
    // brought one counted this way), until an answer brings it back.
    if (state.metricsTest !== includeTest) Object.assign(state, { metrics: null, metricsBuilds: null, metricsTest: null });
    if (buildsData.list !== null && buildsData.test !== includeTest) {
      Object.assign(buildsData, { list: null, test: null });
      drawBuildsPicker();
    }
  } finally {
    if (seq === metricsSeq) state.metricsBusy = false;
  }
  if (!shell.main) return;
  updateChrome();
  if (currentView().data === 'metrics') renderView();
}

async function loadReports() {
  const seq = ++reportsSeq;
  const includeTest = state.includeTest;
  let move = false;
  state.reportsBusy = true;
  state.reportsError = null;
  updateChrome();
  try {
    const answer = await call({ action: 'reports', filter: state.reportsFilter, include_test: includeTest });
    if (seq !== reportsSeq) return;
    if (Array.isArray(answer?.reports)) answer.reports.forEach(keepReport);
    state.reports = answer;
    state.reportsTest = includeTest;
    move = settleHome(answer);
  } catch (e) {
    if (e instanceof SignedOut || seq !== reportsSeq) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    state.reportsError = e;
    // After a flip, a list counted the other way is not kept as this one, nor its counts in the badge (which falls back to the metrics).
    if (state.reportsTest !== includeTest) Object.assign(state, { reports: null, reportsTest: null });
  } finally {
    if (seq === reportsSeq) state.reportsBusy = false;
  }
  if (!shell.main) return;
  updateChrome();
  if (move) route();
  else if (currentView().data === 'reports') renderView();
}

/** The profile photos set in the last 30 days, for the list under Reports. */
async function loadAvatars() {
  const seq = ++avatarsSeq;
  const hadError = state.avatarsError !== null;
  state.avatarsBusy = true;
  state.avatarsError = null;
  updateChrome();
  if (hadError || !state.avatars) drawAvatars(); // a drawn list stays until the new one lands
  try {
    const answer = await call({ action: 'avatars', days: AVATAR_DAYS });
    if (seq !== avatarsSeq) return;
    takeThumbs(answer); // each small photo's hour-long link is used now and not kept
    state.avatars = answer;
  } catch (e) {
    if (e instanceof SignedOut || seq !== avatarsSeq) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    state.avatarsError = e;
  } finally {
    if (seq === avatarsSeq) state.avatarsBusy = false;
  }
  if (!shell.main) return;
  updateChrome();
  drawAvatars();
}

function refresh() {
  loadMetrics();
  loadReports();
  loadAvatars();
}

function toggleTest() {
  state.includeTest = !state.includeTest;
  loadMetrics();
  loadReports(); // Reports and its badge follow the switch (admin-dashboard leaves test accounts' reports out unless include_test)
  restartEvents(); // only when the Events view is open
}

// ── The signed-in page: header, nav, main ───────────────────────────────────

function teardown() {
  destroyCharts();
  stopEvents();
  releasePhotos();
  dropThumbs();
  shell = {};
  clear(root);
}

function buildShell() {
  teardown();
  shell.generated = el('span', { class: 'generated' });
  shell.switch = el('button', { class: 'switch', type: 'button', role: 'switch', onclick: toggleTest },
    el('span', { class: 'switch-track', 'aria-hidden': 'true' }, el('span', { class: 'switch-knob' })),
    el('span', {}, 'Hide test accounts'),
  );
  shell.refresh = el('button', { class: 'btn', type: 'button', onclick: refresh }, 'Refresh');
  shell.buildsText = el('span', {});
  shell.builds = el('button', {
    class: 'btn builds-btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'builds-panel',
    onclick: () => setBuildsOpen(shell.buildsPanel.hidden),
  }, shell.buildsText, el('span', { class: 'picker-mark', 'aria-hidden': 'true' }, '▾'));
  shell.buildsQuick = seg('Builds', BUILDS_QUICK, state.builds, setBuilds);
  shell.buildsList = el('div', { class: 'builds-groups' });
  shell.buildsPanel = el('div', { class: 'builds-panel', id: 'builds-panel', hidden: true },
    shell.buildsQuick,
    el('p', { class: 'hint' }, 'Applies to figures from app events: opens, sessions, screens, glug sources and the Events view. Glugs, scans and sign-ups count every build.'),
    shell.buildsList);
  shell.buildsMenu = el('div', { class: 'builds-menu' }, shell.builds, shell.buildsPanel); // the panel is a popover from its button
  const name = (typeof state.me?.display_name === 'string' && state.me.display_name.trim()) || 'Admin';

  const header = el('header', { class: 'top' },
    el('div', { class: 'top-brand' },
      el('span', { class: 'brand' }, 'glug admin'),
      FIXTURE && el('span', { class: 'chip' }, 'Fixture')),
    el('div', { class: 'top-data' }, shell.generated,
      el('div', { class: 'top-controls' }, el('div', { class: 'top-filters' }, shell.switch, shell.buildsMenu), shell.refresh)),
    el('div', { class: 'top-user' },
      el('span', { class: 'who' }, name),
      el('button', { class: 'btn', type: 'button', onclick: () => endSession('') }, 'Sign out')),
  );

  shell.badge = el('span', { class: 'badge', 'aria-hidden': 'true', hidden: true });
  shell.badgeText = el('span', { class: 'visually-hidden' });
  shell.links = new Map();
  shell.nav = el('nav', { class: 'views', 'aria-label': 'Views' }, VIEWS.map((v) => {
    const link = el('a', { class: 'view-link', href: `#${v.id}` },
      el('span', {}, v.label),
      v.id === 'reports' && [shell.badge, shell.badgeText]);
    shell.links.set(v.id, link);
    return link;
  }));
  shell.main = el('main', { class: 'main', id: 'main', tabindex: '-1' });

  root.append(el('div', { class: 'shell' }, header, shell.nav, shell.main));
  buildsData.drawn = '';
  drawBuildsPicker();
  updateChrome();
}

function currentView() {
  return VIEWS.find((v) => v.id === state.view) ?? VIEWS[1];
}

/** The view the address names, or null. */
function hashView() {
  const id = location.hash.slice(1);
  return VIEWS.some((v) => v.id === id) ? id : null;
}

/** /admin opens on Reports while at least one report is open (the founders' alert opens the bare address), else on
 *  Overview. Decided once, by the first answer to the reports read after the sign-in, and only while no view was
 *  named or chosen. The address stays bare, so a reload decides afresh. True when the page has to move. */
function settleHome(answer) {
  if (!state.homeOpen) return false;
  state.homeOpen = false;
  if (!(answer?.open_count > 0)) return false;
  state.home = 'reports';
  return true;
}

function route() {
  const named = hashView();
  const was = state.view;
  if (named) state.homeOpen = false; // a view was named or chosen: the first reports answer moves nobody
  state.view = named ?? state.home;
  // Leaving a view closes and empties its Delete account, Block and Unblock confirms, so a typed name and an armed
  // button never wait for the way back. A redraw inside the view keeps them, and so does one still on its way, until
  // it answers.
  if (state.view !== was) {
    for (const [key, kept] of state.confirms) if (CLOSED_BY_LEAVING.has(kept.kind) && !kept.panel.sending) state.confirms.delete(key);
  }
  setBuildsOpen(false);
  renderView();
  // keep the current tab in sight in the phone tab row
  const link = shell.links.get(state.view);
  const nav = shell.nav;
  if (link && nav.scrollWidth > nav.clientWidth) {
    nav.scrollLeft = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
  }
}

/** The header, the nav state and the Reports badge, from whatever is loaded. */
function updateChrome() {
  if (!shell.main) return;
  const m = state.metrics;
  shell.generated.textContent = m
    ? `${state.metricsBusy ? 'Refreshing. ' : ''}Data from ${stamp(m.generatedAt, true)}`
    : state.metricsBusy ? 'Loading data' : 'No data loaded';
  shell.switch.setAttribute('aria-checked', String(!state.includeTest));
  updateBuildsPicker();
  shell.refresh.disabled = state.metricsBusy || state.reportsBusy || state.avatarsBusy;

  const open = state.reports?.open_count ?? m?.admin?.reports?.open ?? 0;
  const overdue = state.reports?.overdue_count ?? m?.admin?.reports?.overdue ?? 0;
  shell.badge.hidden = !(open > 0);
  shell.badge.textContent = open > 0 ? int(open) : '';
  shell.badge.classList.toggle('is-overdue', overdue > 0);
  shell.badgeText.textContent = open > 0
    ? `, ${int(open)} open${overdue > 0 ? `, ${int(overdue)} over 24 hours` : ''}`
    : '';

  for (const [id, link] of shell.links) {
    if (id === state.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const view = currentView();
  const refetching = (view.data === 'metrics' && state.metricsBusy && state.metrics !== null) ||
    (view.data === 'reports' && state.reportsBusy && state.reports !== null);
  shell.main.classList.toggle('is-busy', refetching); // the old figures stay, dimmed, until the new ones land
}

function renderView() {
  if (!shell.main) return;
  const typing = focusedDraft(); // a form field being typed in keeps its focus through the redraw
  destroyCharts();
  stopEvents();
  releasePhotos(); // the view is drawn again or left: its photos go with it
  shell.reportsSummary = null;
  shell.avatars = null;
  const view = currentView();
  const body = [el('h1', { class: 'view-title' }, view.label)];
  if (view.data === 'metrics') {
    if (state.metricsError) {
      body.push(problem(
        state.metrics
          ? `The last refresh failed (${errorText(state.metricsError)}). These figures are from ${stamp(state.metrics.generatedAt)}.`
          : `The figures did not load (${errorText(state.metricsError)}).`,
        loadMetrics,
      ));
    }
    if (state.metrics) body.push(view.render(state.metrics));
    else if (!state.metricsError) body.push(loading());
  } else {
    body.push(view.render());
  }
  clear(shell.main);
  add(shell.main, body);
  refocus(typing, shell.main);
  mountCharts();
  if (view.id === 'events') startEvents();
  updateChrome();
}

/** The form field being typed in, so a redraw can give it back its focus and caret: the same field (a kept confirm's)
 *  or the one drawn again in its place (a Close form's, found by its data-draft name). */
function focusedDraft() {
  const a = document.activeElement;
  if (!a || !shell.main?.contains(a) || !a.matches('input, textarea')) return null;
  return { node: a, name: a.dataset.draft ?? null, start: a.selectionStart, end: a.selectionEnd };
}

function refocus(typing, root) {
  if (!typing || !root) return false;
  const node = typing.node.isConnected
    ? typing.node
    : typing.name && [...root.querySelectorAll('[data-draft]')].find((n) => n.dataset.draft === typing.name);
  if (!node) return false;
  node.focus({ preventScroll: true });
  if (typeof typing.start === 'number') node.setSelectionRange(typing.start, typing.end);
  return true;
}

// ── Builds ──────────────────────────────────────────────────────────────────
//
// Which app builds the event figures and the Events view count: every metrics
// and events call carries `builds`, "release" (the store builds, the server's
// default), "all", or a list of build keys picked from the `builds` list each
// answer carries. Logs, scans and sign-ups count every build whatever it says.
// A server from before the scope ignores the key and sends no list: the panel
// then offers the two quick choices only, and no figure says the chosen builds
// have no events, since nothing was filtered.

const BUILDS_QUICK = [['release', 'Store builds'], ['all', 'All builds']];
const PLATFORM_ORDER = ['ios', 'android', 'web'];
const buildsData = { list: null, test: null, known: new Map(), drawn: '' }; // the last answer's list and the include_test it was counted with; every build seen; what the panel shows

/** The panel floats over the page from the header button and takes no room, so opening it
 *  moves nothing. A choice in it applies at once and leaves it open; it closes on a press
 *  outside it, on Escape (see boot) and when the view changes (see route). */
function setBuildsOpen(open) {
  if (!shell.buildsPanel) return;
  shell.buildsPanel.hidden = !open;
  shell.builds.setAttribute('aria-expanded', String(open));
}

/** The choice this browser kept, or Store builds. */
function savedBuilds() {
  try {
    const v = JSON.parse(localStorage.getItem(BUILDS_STORE));
    if (v === 'release' || v === 'all') return v;
    const keys = Array.isArray(v) ? [...new Set(v.filter((k) => typeof k === 'string' && k !== ''))].sort() : [];
    if (keys.length > 0) return keys;
  } catch {
    // no storage in this browser, or something in it that is not a choice
  }
  return 'release';
}

function buildsParam() {
  return Array.isArray(state.builds) ? [...state.builds] : state.builds;
}

/** A new choice: kept in this browser, then the figures and the Events view load again. */
function setBuilds(choice) {
  if (JSON.stringify(choice) === JSON.stringify(state.builds)) return;
  state.builds = choice;
  try {
    localStorage.setItem(BUILDS_STORE, JSON.stringify(choice));
  } catch {
    // the choice then lasts until the page closes
  }
  drawBuildsPicker(); // an unticked build the list no longer has leaves the panel
  loadMetrics();
  restartEvents(); // only when the Events view is open
}

/** Ticking rows makes a custom choice; ticking none goes back to Store builds. */
function pickBuild(key, on) {
  const picked = Array.isArray(state.builds) ? state.builds : [];
  const next = on ? [...new Set([...picked, key])].sort() : picked.filter((k) => k !== key);
  setBuilds(next.length > 0 ? next : 'release');
}

/** "Show all builds", from a figure or the Events view. The button goes when the view
 *  redraws, so the focus moves to the header control, which now says All builds. */
function showAllBuilds() {
  setBuilds('all');
  shell.builds?.focus({ preventScroll: true });
}

/** Whether the loaded figures were filtered by build: the server knows builds (its answer
 *  carries the list) and the choice was not "all". */
function byBuilds(m) {
  return Array.isArray(m.builds) && state.metricsBuilds !== 'all';
}

/** The list comes with every metrics and events answer, and is null from a server that does not know builds. */
function syncBuilds(answer, includeTest) {
  const list = Array.isArray(answer?.builds)
    ? answer.builds.filter((b, i, all) => typeof b?.key === 'string' && b.key !== '' && all.findIndex((x) => x?.key === b.key) === i)
    : null;
  buildsData.list = list;
  buildsData.test = includeTest;
  for (const b of list ?? []) buildsData.known.set(b.key, b);
  drawBuildsPicker();
}

const buildText = (v) => (typeof v === 'string' || isNum(v) ? String(v).trim() : '');

/** "iOS 1.0.1 (33)": the platform, the version and the build number. */
function buildName(b) {
  const build = buildText(b.build);
  const platform = Object.hasOwn(PLATFORMS, b.platform) ? PLATFORMS[b.platform] : buildText(b.platform);
  const name = [platform, buildText(b.app_version), build && `(${build})`].filter(Boolean).join(' ');
  return name || b.key;
}

/** A last-seen time (or date) as its New York day, "Nov 3", with the year when it is not this one. */
function seenDay(v) {
  const t = typeof v === 'string' && ISO_DAY.test(v) ? Date.parse(`${v}T12:00:00Z`) : eventMs(v);
  if (!Number.isFinite(t)) return NA;
  const p = nyClock(t);
  const date = `${MONTHS[Number(p.month) - 1]} ${Number(p.day)}`;
  return p.year === nyClock(Date.now()).year ? date : `${date}, ${p.year}`;
}

function buildOrder(x, y) {
  const rank = (b) => (PLATFORM_ORDER.includes(b.platform) ? PLATFORM_ORDER.indexOf(b.platform) : PLATFORM_ORDER.length);
  const desc = (a, b) => buildText(b).localeCompare(buildText(a), 'en', { numeric: true });
  return rank(x) - rank(y) || desc(x.app_version, y.app_version) || desc(x.build, y.build) ||
    buildText(x.commit).localeCompare(buildText(y.commit)) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
}

/** The checklist: the server's builds, Store then Dev, and under Not in the list any picked
 *  build the list does not have now. Redrawn only when what it shows changes, so the live
 *  feed's answers every 5 s do not rebuild it under the pointer. */
function drawBuildsPicker() {
  const holder = shell.buildsList;
  if (!holder) return;
  const list = buildsData.list ?? [];
  const listed = new Set(list.map((b) => b.key));
  const missing = (Array.isArray(state.builds) ? state.builds : []).filter((k) => !listed.has(k))
    .map((k) => buildsData.known.get(k) ?? { key: k });
  const row = (b, gone) => ({
    key: b.key,
    name: buildName(b),
    commit: b.channel !== 'release' ? buildText(b.commit).slice(0, 7) : '',
    newest: !gone && b.is_newest_release === true,
    meta: gone ? '' : `${plural(b.users, 'person', 'people')}, last seen ${seenDay(b.last_seen)}`,
  });
  const groups = [
    ['Store', list.filter((b) => b.channel === 'release').sort(buildOrder).map((b) => row(b, false))],
    ['Dev', list.filter((b) => b.channel !== 'release').sort(buildOrder).map((b) => row(b, false))],
    ['Not in the list', missing.map((b) => row(b, true)).sort((x, y) => x.name.localeCompare(y.name, 'en', { numeric: true }))],
  ].filter(([, rows]) => rows.length > 0);
  const drawn = JSON.stringify(groups);
  if (drawn === buildsData.drawn) return;
  buildsData.drawn = drawn;

  const focused = holder.contains(document.activeElement) ? document.activeElement.value : null;
  clear(holder);
  for (const [title, rows] of groups) {
    holder.append(el('fieldset', { class: 'builds-group' }, el('legend', {}, title), rows.map((b) => {
      const box = el('input', { type: 'checkbox', value: b.key });
      box.addEventListener('change', () => pickBuild(b.key, box.checked));
      return el('label', { class: 'pick build-pick' }, box,
        el('span', { class: 'build-text' },
          el('span', { class: 'build-name' },
            b.name,
            b.commit ? [' ', el('span', { class: 'build-commit' }, b.commit)] : null,
            b.newest && [' ', el('span', { class: 'chip' }, 'newest')]),
          b.meta ? [' ', el('span', { class: 'build-meta' }, b.meta)] : null));
    })));
  }
  updateBuildsPicker();
  if (focused !== null) [...holder.querySelectorAll('input')].find((box) => box.value === focused)?.focus();
}

/** The header label, the quick choice that is on, and the ticks. */
function updateBuildsPicker() {
  if (!shell.builds) return;
  const b = state.builds;
  shell.buildsText.textContent = Array.isArray(b) ? plural(b.length, 'build', 'builds') : b === 'all' ? 'All builds' : 'Store builds';
  BUILDS_QUICK.forEach(([value], i) => shell.buildsQuick.children[i].setAttribute('aria-pressed', String(value === b)));
  const picked = new Set(Array.isArray(b) ? b : []);
  for (const box of shell.buildsList.querySelectorAll('input')) box.checked = picked.has(box.value);
}

// ── Building blocks ─────────────────────────────────────────────────────────

function card(title, ...children) {
  return el('section', { class: 'card' }, title && el('h2', { class: 'card-title' }, title), children);
}

function intro(text) {
  return el('p', { class: 'view-intro' }, text);
}

function note(text) {
  return el('p', { class: 'note' }, text);
}

function subTitle(text) {
  return el('h3', { class: 'sub-title' }, text);
}

function loading() {
  return el('p', { class: 'loading' }, 'Loading');
}

function empty(text) {
  return el('p', { class: 'empty' }, text);
}

function problem(text, retry) {
  return el('div', { class: 'notice is-error', role: 'alert' },
    el('p', {}, text),
    retry && el('button', { class: 'btn', type: 'button', onclick: retry }, 'Try again'));
}

/** What an events-basis chart or matrix shows while app_events is empty. */
function pending(label) {
  return el('p', { class: 'pending' }, label && el('span', { class: 'pending-label' }, label), EVENTS_PENDING);
}

/** What an event figure or the Events view says when the chosen builds have no events, and the way back to every build. */
function buildsEmptyLine(text = NO_BUILD_EVENTS) {
  return el('span', { class: 'builds-empty' },
    el('span', {}, text),
    el('button', { class: 'btn', type: 'button', onclick: showAllBuilds }, 'Show all builds'));
}

/** An event figure with nothing to show: pending() while no build has sent an event,
 *  else the line that says the chosen builds have none. */
function noEvents(m, label) {
  if (!byBuilds(m)) return pending(label);
  return el('div', { class: 'pending' }, label && el('span', { class: 'pending-label' }, label), buildsEmptyLine());
}

/** Under a build choice only the chosen builds' rows count, while preferredBasis
 *  can still say "events" because of the other builds. */
function hasEvents(m) {
  return m.admin.engagement.sessions.eventRows > 0 || (!byBuilds(m) && m.admin.scope.preferredBasis === 'events');
}

function scopeNote(m) {
  const s = m.admin.scope;
  return s.includeTest
    ? ' Test accounts are counted.'
    : ` ${plural(s.testAccounts, 'test account is', 'test accounts are')} left out.`;
}

function grid(n, ...children) {
  return el('div', { class: `grid-${n}` }, children);
}

function tiles(list) {
  return el('div', { class: 'tiles' }, list.filter(Boolean).map((t) => el('div', { class: 'tile' },
    el('div', { class: 'tile-label' }, t.label),
    el('div', { class: 'tile-value' }, t.value),
    t.sub && el('div', { class: 'tile-sub' }, t.sub),
  )));
}

function kv(rows) {
  return el('dl', { class: 'kv' }, rows.filter(Boolean).map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
}

/** A segmented switch (7d / 30d / 90d / All, Open / All). */
function seg(label, options, current, onPick) {
  const group = el('div', { class: 'seg', role: 'group', 'aria-label': label });
  for (const [value, text] of options) {
    const button = el('button', { type: 'button', 'aria-pressed': String(value === current) }, text);
    button.addEventListener('click', () => {
      for (const other of group.children) other.setAttribute('aria-pressed', String(other === button));
      onPick(value);
    });
    group.append(button);
  }
  return group;
}

function barLine(value, max, text) {
  const fill = el('span', { class: 'bar-fill' });
  const width = max > 0 && isNum(value) ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  fill.style.width = `${width}%`; // CSSOM, which the page's style-src 'self' allows
  return el('span', { class: 'bar-line' },
    el('span', { class: 'bar', 'aria-hidden': 'true' }, fill),
    el('span', { class: 'bar-text' }, text));
}

/** A few labelled counts with a bar and their share of `total`. */
function breakdown(title, rows, total) {
  const max = Math.max(0, ...rows.map(([, v]) => (isNum(v) ? v : 0)));
  return el('div', { class: 'breakdown' },
    title && subTitle(title),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data' }, el('tbody', {}, rows.map(([label, v]) => el('tr', {},
      el('th', { scope: 'row' }, label),
      el('td', { class: 'bar-cell num' }, barLine(v, max, int(v))),
      el('td', { class: 'num muted' }, total > 0 && isNum(v) ? share(v / total) : NA),
    ))))));
}

/** A small fixed table: the first cell of each row is its header. A cell can
 *  be { span, text, cls } to run across several columns. */
function staticTable(headers, rows) {
  return el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
    el('thead', {}, el('tr', {}, headers.map((h, i) => el('th', { scope: 'col', class: i > 0 ? 'num' : null }, h)))),
    el('tbody', {}, rows.map((row) => el('tr', {}, row.map((c, i) => {
      if (i === 0) return el('th', { scope: 'row' }, c);
      if (c && typeof c === 'object') return el('td', { colspan: c.span, class: c.cls ?? 'num' }, c.text);
      return el('td', { class: 'num' }, c);
    })))),
  ));
}

/**
 * A data table. Over 10 rows it sorts by clicking a header and, on phones,
 * scrolls inside its own box. `search` (row -> text) adds a search box.
 * `detail` (row -> nodes) lets every row open in place, with what it returns on a line of its
 * own below: a tap anywhere on the row opens and closes it, and the first cell's content becomes
 * the button that does so from the keyboard. `rowKey` (row -> string) keeps a row open through
 * sorting, searching and a refresh.
 * Columns: { key, label, num?, bar?, wrap?, rowHeader?, value?(row), fmt?(v, row), cell?(row) }.
 */
function dataTable({ id, columns, rows, search, searchLabel = 'Search', emptyText = 'Nothing yet.', tableClass = 'data', detail, rowKey }) {
  if (!rows || rows.length === 0) return empty(emptyText);
  let st = state.tables.get(id);
  if (!st) {
    st = { key: null, dir: 'desc', query: '', open: new Set() };
    state.tables.set(id, st);
  }
  const indexOf = new Map(rows.map((r, i) => [r, i]));
  const sortable = rows.length > 10;
  const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key]);
  const maxes = new Map(columns.filter((c) => c.bar).map((c) => [c.key, Math.max(0, ...rows.map((r) => {
    const v = valueOf(c, r);
    return isNum(v) ? v : 0;
  }))]));

  const tbody = el('tbody');
  const count = el('span', { class: 'table-count', 'aria-live': 'polite' });
  const heads = columns.map((col) => {
    const th = el('th', { scope: 'col', class: cls(col.num && 'num') });
    if (!sortable) {
      th.textContent = col.label;
      return th;
    }
    const mark = el('span', { class: 'sort-mark', 'aria-hidden': 'true' });
    th.append(el('button', {
      type: 'button',
      class: 'sort-btn',
      onclick: () => {
        if (st.key === col.key) st.dir = st.dir === 'asc' ? 'desc' : 'asc';
        else {
          st.key = col.key;
          st.dir = col.num ? 'desc' : 'asc';
        }
        draw();
      },
    }, col.label, mark));
    return th;
  });

  function makeCell(col, row) {
    if (col.cell) return col.cell(row);
    const raw = valueOf(col, row);
    const text = col.fmt ? col.fmt(raw, row) : raw === null || raw === undefined || raw === '' ? NA : String(raw);
    const node = el(col.rowHeader ? 'th' : 'td', {
      class: cls(col.num && 'num', col.wrap && 'wrap', col.bar && 'bar-cell', col.cls),
      scope: col.rowHeader ? 'row' : null,
    });
    if (col.bar) node.append(barLine(raw, maxes.get(col.key), text));
    else node.textContent = text;
    return node;
  }

  function draw() {
    let list = rows;
    if (search && st.query.trim()) {
      const q = st.query.trim().toLowerCase();
      list = list.filter((r) => search(r).toLowerCase().includes(q));
    }
    if (sortable && st.key) {
      const col = columns.find((c) => c.key === st.key);
      if (col) list = sortRows(list, (r) => valueOf(col, r), st.dir);
    }
    clear(tbody);
    for (const row of list) {
      const cells = columns.map((col) => makeCell(col, row));
      if (detail) tbody.append(...openable(row, cells));
      else tbody.append(el('tr', {}, cells));
    }
    if (list.length === 0) tbody.append(el('tr', {}, el('td', { class: 'empty', colspan: columns.length }, 'No matches.')));
    if (search) count.textContent = `${int(list.length)} of ${int(rows.length)}`;
    if (sortable) {
      columns.forEach((col, i) => {
        const on = st.key === col.key;
        if (on) heads[i].setAttribute('aria-sort', st.dir === 'asc' ? 'ascending' : 'descending');
        else heads[i].removeAttribute('aria-sort');
        const mark = heads[i].querySelector('.sort-mark');
        mark.textContent = on ? (st.dir === 'asc' ? '↑' : '↓') : '↕'; // a faint mark says the header sorts
        mark.classList.toggle('is-idle', !on);
      });
    }
  }

  /** A row that opens: the row, then its detail row (hidden while closed, filled the first time it opens). */
  function openable(row, cells) {
    const i = indexOf.get(row);
    const key = rowKey ? rowKey(row) : i;
    const detailId = `${id}-detail-${i}`;
    const toggle = el('button', { type: 'button', class: 'row-toggle', 'aria-expanded': 'false', 'aria-controls': detailId },
      el('span', { class: 'row-mark', 'aria-hidden': 'true' }),
      el('span', { class: 'row-toggle-text' }, [...cells[0].childNodes]));
    cells[0].append(toggle);
    const body = el('div', { class: 'row-detail-body' });
    const more = el('tr', { class: 'row-detail', id: detailId, hidden: true }, el('td', { colspan: columns.length }, body));
    const tr = el('tr', { class: 'is-openable' }, cells);
    const set = (open) => {
      if (open && !body.firstChild) add(body, [detail(row)]);
      more.hidden = !open;
      tr.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (open) st.open.add(key);
      else st.open.delete(key);
    };
    tr.addEventListener('click', (e) => {
      // a drag that selects text in the row is not a tap (a click from the keyboard has detail 0)
      const sel = window.getSelection();
      if (e.detail > 0 && sel && !sel.isCollapsed && tr.contains(sel.anchorNode)) return;
      set(more.hidden);
    });
    if (st.open.has(key)) set(true);
    return [tr, more];
  }

  const tools = search && el('div', { class: 'table-tools' },
    el('input', {
      class: 'input input-search', type: 'search', name: `${id}-search`, placeholder: searchLabel, 'aria-label': searchLabel,
      value: st.query,
      oninput: (e) => {
        st.query = e.target.value;
        draw();
      },
    }),
    count);
  draw();
  return el('div', { class: 'table-block' },
    tools,
    el('div', { class: cls('table-wrap', rows.length > 10 && 'is-long', detail && 'has-detail') },
      el('table', { class: tableClass }, el('thead', {}, el('tr', {}, heads)), tbody)));
}

/** Nulls sort last whichever way; numbers as numbers, text in natural order. */
function sortRows(list, get, dir) {
  return [...list].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    const xNone = x === null || x === undefined || x === '';
    const yNone = y === null || y === undefined || y === '';
    if (xNone || yNone) return xNone === yNone ? 0 : xNone ? 1 : -1;
    const cmp = typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' });
    return dir === 'asc' ? cmp : -cmp;
  });
}

/** A cell shaded by its share, one hue light to dark (vine-olive). */
function shadeCell(node, amount) {
  node.style.backgroundColor = `rgba(70, 75, 54, ${(0.06 + 0.86 * amount).toFixed(3)})`;
  if (amount >= 0.5) node.classList.add('is-dark');
  return node;
}

/** A retention matrix: one row per weekly sign-up cohort, weeks 0 to 12. */
function retentionTable(id, cohorts, weekCount) {
  const weekColumns = Array.from({ length: weekCount }, (_, k) => ({
    key: `w${k}`,
    label: String(k),
    num: true,
    value: (c) => (isNum(c.weeks[k]) ? c.weeks[k] : null),
    cell: (c) => {
      const v = c.weeks[k];
      if (!isNum(v)) return el('td', { class: 'is-na' }, NA);
      return shadeCell(el('td', { title: share(v) }, `${Math.round(v * 100)}%`), v);
    },
  }));
  return dataTable({
    id,
    rows: cohorts,
    tableClass: 'heat',
    emptyText: 'No cohorts yet.',
    columns: [
      {
        key: 'weekStart',
        label: 'Cohort',
        cell: (c) => el('th', { scope: 'row', class: 'cohort' },
          el('span', { class: 'cohort-week' }, `Week of ${day(c.weekStart)}`),
          el('span', { class: 'cohort-size' }, plural(c.size, 'user', 'users'))),
      },
      ...weekColumns,
    ],
  });
}

// ── Charts ──────────────────────────────────────────────────────────────────

let C = {}; // chart colours, read from the CSS tokens at boot
let charts = [];
let pendingMounts = [];

// Every second series carries a dash pattern or markers as well as its colour.
const SERIES = [
  { color: 'olive', dash: [] },
  { color: 'wine', dash: [6, 4] },
  { color: 'sage', dash: [], points: true },
  { color: 'dust', dash: [2, 3], points: true },
];
const RANGES = [['7', '7d'], ['30', '30d'], ['90', '90d'], ['all', 'All']];
const DOTS_MAX = 60; // a line with more points than this is drawn without its dots
const RANGE_WORDS = { 7: 'last 7 days', 30: 'last 30 days', 90: 'last 90 days', all: 'all time' };

function readColors() {
  const css = getComputedStyle(document.documentElement);
  const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return {
    olive: token('--vine-olive', '#464B36'),
    sage: token('--sage', '#6B6E56'),
    dust: token('--dust', '#C4C3B0'),
    ink: token('--ink', '#22251B'),
    bone: token('--bone', '#FBF8F0'),
    card: token('--card', '#FFFDF8'),
    wine: token('--wine-red', '#9B3D4B'),
    grid: 'rgba(34, 37, 27, 0.08)',
  };
}

function destroyCharts() {
  for (const chart of charts) chart.destroy();
  charts = [];
  pendingMounts = [];
}

/** Charts are drawn once their canvas is in the page and has a size. */
function mountCharts() {
  const list = pendingMounts;
  pendingMounts = [];
  for (const mount of list) mount();
}

const crosshair = {
  id: 'glugCrosshair',
  beforeDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() ?? [];
    if (active.length === 0) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = C.dust;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(active[0].element.x, chartArea.top);
    ctx.lineTo(active[0].element.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

/** The points that fall in a range, by the date each point ends on. */
function sliceRange(points, range, x) {
  if (range === 'all' || points.length === 0) return points;
  const endOf = (p) => (x === 'week' ? addDays(p.weekStart, 6) : p.date);
  const today = state.metrics?.admin?.scope?.today ?? endOf(points[points.length - 1]);
  const cutoff = addDays(today, -(Number(range) - 1));
  return points.filter((p) => endOf(p) >= cutoff);
}

/** The ranges that change something: one stands when it shows more points than the next shorter one. When 90d would
 *  already show every point, All stands in its place. */
function offeredRanges(points, x) {
  const count = (r) => sliceRange(points, r, x).length;
  let shown = count('7');
  return RANGES.filter(([r]) => {
    if (r === '7') return true;
    const n = count(r);
    if (n <= shown || (r === '90' && n === points.length)) return false;
    shown = n;
    return true;
  });
}

function legend(series) {
  return el('ul', { class: 'legend' }, series.map((s, i) => el('li', {}, swatch(SERIES[s.style ?? i]), s.label)));
}

function swatch(style) {
  const svg = svgEl('svg', { width: 26, height: 10, viewBox: '0 0 26 10', 'aria-hidden': 'true', focusable: 'false' });
  const line = svgEl('line', {
    x1: 1, y1: 5, x2: 25, y2: 5, stroke: C[style.color], 'stroke-width': 2, 'stroke-linecap': 'round',
  });
  if (style.dash.length) line.setAttribute('stroke-dasharray', style.dash.join(' '));
  svg.append(line);
  if (style.points) svg.append(svgEl('circle', { cx: 13, cy: 5, r: 3.5, fill: C[style.color], stroke: C.card, 'stroke-width': 1.5 }));
  return svg;
}

/**
 * A time-series chart with its own 7d / 30d / 90d / All switch, sliced here. The switch has only the ranges that change
 * something, and is left out when one is left.
 *   x       'day' (points carry `date`) or 'week' (points carry `weekStart`)
 *   type    'line', or 'bar' for one series (a partial week is the lighter bar)
 *   series  [{ label, value(point), style? }]: style is the SERIES slot, so a
 *           series keeps its colour and dash when another one is missing
 *   fmt     formats values in the tooltip and on the y axis
 *   extra   (point) -> more tooltip lines
 */
function chartCard(o) {
  const { id, title, x, type = 'line', points = [], series, fmt = int, extra, percent = false, notes = [] } = o;
  const ranges = offeredRanges(points, x);
  const wanted = state.ranges.get(id) ?? o.range ?? (x === 'day' ? '30' : 'all');
  const range = ranges.some(([r]) => r === wanted) ? wanted : ranges.at(-1)[0];
  const canvas = el('canvas', { role: 'img' });
  const box = el('div', { class: 'chart-box' }, canvas);
  const emptyNote = empty(o.emptyText ?? 'Nothing in this range.');
  emptyNote.hidden = true;
  const key = (series.length > 1 || o.legend) && legend(series);
  let chart = null;
  let slice = [];

  const draw = (r) => {
    slice = sliceRange(points, r, x);
    canvas.setAttribute('aria-label', `${type === 'bar' ? 'Bar' : 'Line'} chart: ${title}, ${RANGE_WORDS[r]}.`);
    const has = slice.some((p) => series.some((s) => isNum(s.value(p))));
    box.hidden = !has;
    emptyNote.hidden = has;
    if (key) key.classList.toggle('no-dots', slice.length > DOTS_MAX);
    if (!has) return;
    const data = chartData(slice, x, type, series);
    if (chart) {
      chart.data = data;
      chart.update('none');
      return;
    }
    chart = new window.Chart(canvas, chartConfig({ type, data, x, fmt, percent, extra, getSlice: () => slice }));
    charts.push(chart);
  };
  pendingMounts.push(() => draw(range));

  return el('div', { class: 'chart' },
    el('div', { class: 'chart-head' },
      el('h3', { class: 'chart-title' }, title),
      ranges.length > 1 && seg(`Range for ${title}`, ranges, range, (r) => {
        state.ranges.set(id, r);
        draw(r);
      })),
    key,
    box,
    emptyNote,
    notes);
}

function chartData(slice, x, type, series) {
  const dots = slice.length <= DOTS_MAX;
  const labels = slice.map((p) => day(x === 'week' ? p.weekStart : p.date));
  const datasets = series.map((s, i) => {
    const style = SERIES[s.style ?? i];
    const color = C[style.color];
    const data = slice.map((p) => {
      const v = s.value(p);
      return isNum(v) ? v : null;
    });
    if (type === 'bar') {
      const fills = slice.map((p) => (p.partial ? C.dust : color));
      return {
        label: s.label, data, backgroundColor: fills, hoverBackgroundColor: fills,
        borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'start', maxBarThickness: 24,
        categoryPercentage: 0.9, barPercentage: 0.9,
      };
    }
    return {
      label: s.label, data, borderColor: color, backgroundColor: color, borderWidth: 2,
      borderDash: style.dash, borderCapStyle: 'round', borderJoinStyle: 'round', tension: 0, spanGaps: false, fill: false,
      pointRadius: style.points && dots ? 3 : 0, pointHoverRadius: 4, pointHitRadius: 10,
      pointBackgroundColor: color, pointBorderColor: C.card, pointBorderWidth: style.points ? 1.5 : 1,
    };
  });
  return { labels, datasets };
}

function chartConfig({ type, data, x, fmt, percent, extra, getSlice }) {
  const yTicks = {
    color: C.sage, padding: 6, maxTicksLimit: 5, font: { size: 11 },
    callback: percent ? (v) => `${v}%` : (v) => fmt(v),
  };
  if (fmt === int) yTicks.precision = 0;
  const yScale = { beginAtZero: true, grid: { color: C.grid }, border: { display: false }, ticks: yTicks };
  if (percent) yScale.suggestedMax = 100;
  const pointAt = (items) => getSlice()[items[0]?.dataIndex];
  return {
    type,
    data,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 6 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: C.ink, titleColor: C.bone, bodyColor: C.bone, footerColor: C.dust,
          titleFont: { weight: '600' }, padding: 8, cornerRadius: 6, boxWidth: 8, boxHeight: 8, boxPadding: 4,
          callbacks: {
            title: (items) => {
              const p = pointAt(items);
              if (!p) return '';
              const label = x === 'week' ? `Week of ${day(p.weekStart)}` : day(p.date);
              return p.partial ? `${label}, so far` : label;
            },
            label: (item) => `${item.dataset.label}: ${isNum(item.raw) ? fmt(item.raw) : NA}`,
            afterBody: (items) => {
              const p = pointAt(items);
              return p && extra ? extra(p) : [];
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: C.grid },
          ticks: { color: C.sage, maxRotation: 0, autoSkip: true, autoSkipPadding: 16, font: { size: 11 } },
        },
        y: yScale,
      },
    },
    plugins: type === 'line' ? [crosshair] : [],
  };
}

/** Weekly rows that only list weeks with something in them, filled with zeros
 *  from the first week to `endWeek`, so the bars keep their real spacing. */
function fillWeeks(rows, key, endWeek) {
  if (rows.length === 0) return [];
  const byWeek = new Map(rows.map((r) => [r.weekStart, r[key]]));
  const last = [...byWeek.keys()].sort().at(-1);
  const stop = endWeek && endWeek > last ? endWeek : last;
  const thisWeek = state.metrics ? mondayOf(state.metrics.admin.scope.today) : null;
  const out = [];
  for (let w = [...byWeek.keys()].sort()[0]; w <= stop; w = addDays(w, 7)) {
    out.push({ weekStart: w, [key]: byWeek.get(w) ?? 0, partial: w === thisWeek });
  }
  return out;
}

// ── Reports ─────────────────────────────────────────────────────────────────

const REASONS = { spam: 'Spam', offensive: 'Offensive', harassment: 'Harassment', profile_photo: 'Profile photo', other: 'Other' };
const TAKEDOWN_KINDS = ['delete_comment', 'remove_avatar', 'reset_name', 'rename_collection', 'hide_collection', 'clear_log_text', 'block_account', 'unblock_account'];
const CLOSED_BY_LEAVING = new Set(['delete_account', 'block_account', 'unblock_account']); // confirms a view change closes
const NOTE_MAX = 1000; // a takedown's, a delete's or a closing note, as admin-dashboard checks it
const NAME_MAX = 40; // a collection's new name
const AVATAR_DAYS = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v) => typeof v === 'string' && UUID_RE.test(v);
/** The account a report's Block or Unblock takes: the reported person, else a comment's author or a glug's owner (the one
 *  admin-dashboard's target_blocked is about). Null when there is none. */
const reportAccount = (rep) => [rep.target_ids?.user_id ?? rep.target_ids?.author_id].find(isId) ?? null;
const CYBERTIPLINE = 'https://report.cybertip.org';

function viewReports() {
  const r = state.reports;
  const out = [el('div', { class: 'view-tools' },
    seg('Which reports', [['open', 'Open'], ['all', 'All']], state.reportsFilter, (f) => {
      state.reportsFilter = f;
      state.reportsNotice = null;
      loadReports();
    }))];
  if (state.reportsNotice) out.push(el('p', { class: 'notice', role: 'status' }, state.reportsNotice));
  if (state.reportsError) out.push(problem(`The reports did not load (${errorText(state.reportsError)}).`, loadReports));
  if (!r) {
    if (!state.reportsError) out.push(loading());
  } else {
    shell.reportsSummary = el('p', { class: 'view-intro' });
    writeReportsSummary();
    out.push(shell.reportsSummary);
    if (r.truncated) out.push(note('Only the newest 200 are shown. More reports match.'));
    out.push(r.reports.length
      ? el('div', { class: 'reports' }, r.reports.map(reportCard))
      : empty(r.filter === 'open' ? 'No open reports.' : 'No reports yet.'));
  }
  out.push(avatarsCard());
  return out;
}

function writeReportsSummary() {
  const r = state.reports;
  if (!r || !shell.reportsSummary) return;
  const counts = [`${int(r.open_count)} open`];
  if (r.overdue_count > 0) counts.push(`${int(r.overdue_count)} over 24 hours`);
  shell.reportsSummary.textContent =
    `${counts.join(', ')}. Showing ${r.filter === 'all' ? 'every report' : 'open reports'}, newest first.`;
}

/** A report as the page keeps it. Every answer that carries reports signs each evidence photo, and its small copy, for
 *  two minutes; the page drops those links at once and asks for fresh ones when a report opens. */
function keepReport(r) {
  if (r !== null && typeof r === 'object') {
    delete r.evidence_photo_url;
    delete r.evidence_thumb_url;
  }
  return r;
}

function wineName(w) {
  return [w?.producer, w?.wine_name, w?.vintage].filter((s) => typeof s === 'string' && s.trim()).join(' ') || NA;
}

function field(label, ...value) {
  return el('div', { class: 'field-row' }, el('div', { class: 'field-label' }, label), el('div', { class: 'field-value' }, value));
}

function targetField(t) {
  switch (t?.kind) {
    case 'user':
      return field('Reported account',
        el('span', { class: 'target-main' }, t.display_name ?? NA),
        el('span', { class: 'target-meta' }, t.is_public ? 'Public profile' : 'Private profile'));
    case 'log': {
      const meta = [
        `By ${t.author_name ?? NA}`,
        t.rating && `Rated ${t.rating}`,
        t.venue_name && `At ${t.venue_name}`,
        t.visibility && (t.visibility === 'public' ? 'Public glug' : 'Private glug'),
      ].filter(Boolean).join(', ');
      return field('Reported glug', el('span', { class: 'target-main' }, wineName(t)), el('span', { class: 'target-meta' }, meta));
    }
    case 'comment':
      return field('Reported comment',
        el('blockquote', { class: 'quote' }, t.body ?? ''),
        el('span', { class: 'target-meta' },
          `By ${t.author_name ?? NA}${t.wine ? `, on a glug for ${wineName(t.wine)}` : ''}`));
    case 'deleted':
      return field('Reported item', el('span', { class: 'target-main' }, 'Deleted after the report was filed.'));
    default:
      return field('Reported item', NA);
  }
}

/** A report: what it names now, its reason and details, and a button that opens its evidence,
 *  its takedowns and, while it is open, the Close form. A closed report keeps Mark open. */
function reportCard(rep) {
  const reviewed = rep.reviewed_at !== null;
  const status = reviewed
    ? rep.reviewer_name
      ? `Reviewed by ${rep.reviewer_name}, ${stamp(rep.reviewed_at)}`
      : `Reviewed ${stamp(rep.reviewed_at)}`
    : 'Open';
  const more = el('div', { class: 'report-more', id: `report-more-${rep.id}`, hidden: true });
  const toggle = el('button', { class: 'btn report-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': more.id },
    el('span', { class: 'row-mark', 'aria-hidden': 'true' }), 'Evidence and actions');
  const reopen = reviewed && el('button', { class: 'btn', type: 'button' }, 'Mark open');
  const saving = state.reportsSaving.get(rep.id); // drawn again while its close or Mark open waits for the answer
  if (reopen && saving) {
    reopen.disabled = true;
    if (saving === 'review') reopen.textContent = 'Saving';
  }
  const error = el('p', { class: 'form-msg is-error', role: 'alert', hidden: true });
  const held = typeof rep.legal_hold_at === 'string';
  const hold = actionRow([holdSpec(rep, () => node)], `hold:${rep.id}`); // every report, open or closed
  const node = el('article', { class: cls('card', 'report', rep.overdue && 'is-overdue', rep.illegal_imagery === true && 'is-illegal'), 'data-id': rep.id },
    el('div', { class: 'report-head' },
      el('h2', { class: 'report-reason' }, REASONS[rep.reason] ?? 'Other'),
      el('span', { class: 'report-age', title: stamp(rep.created_at) }, `Filed ${ageText(rep.age_hours)}`),
      rep.overdue && el('span', { class: 'chip chip-alert' }, 'Over 24 hours'),
      // its evidence is kept 13 months after the last close (glug-app fix series p2): once deleted, it is no longer "preserved"
      rep.illegal_imagery === true && el('span', { class: 'chip chip-illegal' }, rep.evidence_purged === true ? 'Illegal imagery' : 'Illegal imagery: preserved'),
      rep.from_test_account === true && el('span', { class: 'chip' }, 'Filed by a test account'),
      el('span', { class: 'chip chip-blocked', hidden: !isBlocked(rep) }, 'Blocked'),
      held && el('span', { class: 'chip chip-hold' }, `On legal hold since ${dateYear(rep.legal_hold_at)}`)),
    targetField(rep.target),
    field('Details', rep.details ? el('p', { class: 'details' }, rep.details) : el('span', { class: 'muted' }, 'None given')),
    field('Reporter', rep.reporter_name ?? NA),
    textOf(rep.review_note) && field('Closing note', el('p', { class: 'details' }, rep.review_note)),
    el('div', { class: 'report-foot' },
      el('p', { class: 'report-status' }, status),
      el('div', { class: 'report-buttons' }, toggle, reopen)),
    hold,
    error,
    more);
  // Closed, nothing of it stays in the page: its evidence photo is released and was never linked.
  const set = (open) => {
    releasePhotos(more);
    clear(more);
    if (open) add(more, [reportMore(rep, node)]);
    more.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) state.reportsOpen.add(rep.id);
    else {
      state.reportsOpen.delete(rep.id);
      state.photoFails.delete(rep.id); // opened again, its photo is asked for again
    }
  };
  toggle.addEventListener('click', () => set(more.hidden));
  if (reopen) reopen.addEventListener('click', () => review(node, rep, false, reopen, error));
  if (state.reportsOpen.has(rep.id)) set(true);
  return node;
}

function reportMore(rep, node) {
  return [evidenceBlock(rep), accountBlock(rep), takedownBlock(rep), rep.reviewed_at === null && closeForm(rep, node)];
}

// ── A report's evidence: what it named when it was filed ───────────────────

const VISIBILITY = { public: 'Public', private: 'Private' };
const shown = (v) => (typeof v === 'string' && v.trim() ? v : isNum(v) ? String(v) : null);

function evidenceWine(w) {
  return w !== null && typeof w === 'object' ? [w.producer, w.name, w.vintage].map(shown).filter(Boolean).join(' ') || NA : NA;
}

function evidenceBlock(rep) {
  const ev = rep.evidence !== null && typeof rep.evidence === 'object' && !Array.isArray(rep.evidence) ? rep.evidence : null;
  const part = (...children) => el('div', { class: 'report-part' }, subTitle('What was reported, as it was when the report was filed'), children);
  if (rep.evidence_purged === true) {
    return part(el('p', { class: 'muted' }, rep.illegal_imagery === true ? 'Evidence deleted 13 months after the report was closed' : 'Evidence deleted after 90 days'));
  }
  if (!ev) return part(el('p', { class: 'muted' }, 'No copy was kept: the report was filed before Glug kept one.'));
  // how long the copy is kept: until a date once the report is closed, or for as long as a legal hold lasts
  const kept = typeof rep.evidence_kept_until === 'string'
    ? `Evidence kept until ${dateYear(rep.evidence_kept_until)}`
    : typeof rep.legal_hold_at === 'string' ? 'Evidence kept while on legal hold' : null;
  const shownPart = (...children) => part(kept && el('p', { class: 'muted evidence-kept' }, kept), children);
  switch (ev.kind) {
    case 'comment':
      return shownPart(
        field('Text', el('blockquote', { class: 'quote' }, shown(ev.body) ?? '')),
        field('Author', shown(ev.author_name) ?? NA),
        field('Wine', evidenceWine(ev.wine)));
    case 'log': {
      const place = [shown(ev.venue_name), shown(ev.venue_neighborhood)].filter(Boolean).join(', ');
      const words = Array.isArray(ev.descriptors_other) ? ev.descriptors_other.map(shown).filter(Boolean) : [];
      return shownPart(
        field('Owner', shown(ev.owner_name) ?? NA),
        field('Wine', evidenceWine(ev.wine)),
        field('Rating', shown(ev.rating) ?? NA),
        field('Visibility', Object.hasOwn(VISIBILITY, ev.visibility) ? VISIBILITY[ev.visibility] : shown(ev.visibility) ?? NA),
        field('Place', place || 'None'),
        field('Tasting words', words.length > 0 ? words.join(', ') : 'None'));
    }
    case 'user':
      return shownPart(
        field('Display name', shown(ev.display_name) ?? NA),
        field('Profile', ev.is_public === true ? 'Public' : ev.is_public === false ? 'Private' : NA),
        field('Photo', evidencePhoto(rep, ev)),
        isId(rep.target_ids?.user_id) && field('Account id', el('span', { class: 'mono' }, rep.target_ids.user_id)));
    default:
      return shownPart(el('p', { class: 'muted' }, 'The page does not know this kind of copy.'));
  }
}

// ── Who the account was ────────────────────────────────────────────────────
//
// A report marked illegal imagery keeps who the account it is about was (admin-dashboard v34, TargetAccount): what step 3
// above the reports asks the founders to give NCMEC. It is shown here alone, under that report's evidence: never in
// another view, the console or a notice.

/** By last_sign_in_ip_from: where the address came from, or why there is none. */
const ACCOUNT_IP_LINES = {
  sign_in: 'Where its last sign-in still open came from.',
  token_refresh: "Where its last sign-in still open was last refreshed from (the app refreshes a sign-in about every hour while it's used).",
  no_session: 'Not known: the account had signed out on every phone, or was blocked, before Illegal imagery was ticked.',
  no_address: 'Not known: its last sign-in holds no internet address.',
  account_deleted: 'Not known: the account was deleted before Illegal imagery was ticked, and Glug keeps no internet address after that.',
};
/** By lookup, when the account itself was not read. */
const ACCOUNT_LOOKUP_LINES = {
  sign_in_records: 'The account was deleted before Illegal imagery was ticked. These come from its sign-in records, which keep no internet address.',
  nothing: 'The account was deleted before Illegal imagery was ticked, and its sign-in records hold nothing of it.',
  no_account_id: 'This report names no account.',
};
const accountLookupError = (code) => `Couldn't read who the account was (${code ?? 'no code'}). Mark the report open, then close it again with Illegal imagery ticked to try again.`;

function accountBlock(rep) {
  const a = rep.illegal_imagery === true && rep.target_account !== null && typeof rep.target_account === 'object' ? rep.target_account : null;
  if (!a) return null;
  const unknown = 'Not known';
  const time = (v) => (Number.isFinite(Date.parse(v)) ? stampYear(v) : null);
  const ip = shown(a.last_sign_in_ip);
  const ipAt = time(a.last_sign_in_ip_at);
  const ipLine = Object.hasOwn(ACCOUNT_IP_LINES, a.last_sign_in_ip_from) ? ACCOUNT_IP_LINES[a.last_sign_in_ip_from] : null;
  const line = a.lookup === 'error'
    ? accountLookupError(shown(a.error))
    : Object.hasOwn(ACCOUNT_LOOKUP_LINES, a.lookup) ? ACCOUNT_LOOKUP_LINES[a.lookup] : null;
  return el('div', { class: 'report-part report-account' }, subTitle('Who the account was'),
    field('Account id', shown(a.user_id) ? el('span', { class: 'mono' }, a.user_id) : unknown),
    field('Phone number', shown(a.phone) ?? unknown),
    field('Email', shown(a.email) ?? unknown),
    field('Account made', time(a.created_at) ?? unknown),
    field('Last sign-in', time(a.last_sign_in_at) ?? unknown),
    field('Internet address, if known',
      el('span', {}, ip ? (ipAt ? `${ip} at ${ipAt}` : ip) : unknown),
      ipLine && el('span', { class: 'target-meta' }, ipLine)),
    field('Kept', time(a.taken_at) ?? unknown),
    line && el('p', { class: 'muted' }, line));
}

/** A report marked illegal imagery never loads its photo again (the first of the five steps). */
function evidencePhoto(rep, ev) {
  if (rep.illegal_imagery === true) return el('span', { class: 'muted' }, 'Preserved, and not shown here.');
  if (typeof ev.avatar_path !== 'string' || ev.avatar_path === '') {
    return el('span', { class: 'muted' }, 'No profile photo when the report was filed.');
  }
  const holder = el('div', { class: 'evidence-photo' });
  showEvidencePhoto(rep, holder);
  return holder;
}

/** Asks the server for fresh two-minute links, fetches the photo with its own and draws it in `holder`. When the
 *  report also kept the photo's small copy (its thumbnail, what every list's circle drew: admin-dashboard v28), that
 *  copy is fetched with its link at the same time and both are shown side by side, each named; without one the photo
 *  is shown alone, as before. The links live only in this call: never in the page, a link, a download name, the
 *  console or storage. Closing the report releases both photos (see the photos section below). A photo that cannot
 *  load says so once: drawn again (the switch, Refresh, Open/All), its report shows the same words and asks nothing.
 *  Only its Try again asks again, for this report alone. A small copy that alone did not load says so in its own
 *  square beside the photo; its Try again, or any redraw, asks for both again. */
async function showEvidencePhoto(rep, holder) {
  const test = state.reportsTest ?? state.includeTest; // asked like the list this report was drawn from
  const again = () => {
    state.photoFails.delete(rep.id);
    showEvidencePhoto(rep, holder);
  };
  const say = (text, retry) => {
    if (!holder.isConnected && holder.firstChild) return; // the report was closed meanwhile
    releasePhotos(holder);
    clear(holder);
    add(holder, [el('span', { class: 'muted' }, text),
      retry && [' ', el('button', { class: 'link-btn', type: 'button', onclick: again }, 'Try again')]]);
  };
  const fail = (text, retry = true) => {
    if (!holder.isConnected) return; // closed or drawn again meanwhile: the answer is not this card's
    state.photoFails.set(rep.id, { text, retry });
    say(text, retry);
  };
  const failed = state.photoFails.get(rep.id);
  if (failed) {
    say(failed.text, failed.retry);
    return;
  }
  say('Loading the photo');
  let links;
  try {
    links = await freshPhotoUrls(rep.id, rep.reviewed_at === null, test);
  } catch (e) {
    if (e instanceof SignedOut) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    fail(`The photo's link did not load (${errorText(e)}).`);
    return;
  }
  if (!holder.isConnected) return;
  if (links === PRESERVED) {
    fail('Preserved, and not shown here.', false); // marked illegal imagery since this card was drawn: never loaded again
    return;
  }
  if (links === undefined) {
    fail('The server no longer lists this report, so its photo cannot be shown.');
    return;
  }
  if (!photoUrlOk(links.photo)) {
    fail('The private copy of the photo is not ready yet.');
    return;
  }
  const photo = newPhoto('evidence-img', 'The reported profile photo', holder);
  // its small copy, drawn the size of a listed photo and released with the photo (both have `holder` as their home)
  const small = photoUrlOk(links.thumb) ? newPhoto('evidence-img', 'The reported small photo', holder) : null;
  const [big, little] = await Promise.allSettled([
    loadPhoto(photo, links.photo, EVIDENCE_BOX, false),
    small && loadPhoto(small, links.thumb, AVATAR_BOX, false),
  ]);
  if (big.status === 'rejected') {
    if (photos.has(photo)) fail('The photo did not load.');
    return;
  }
  if (!big.value) return; // released: the report was closed meanwhile, and its small copy with it
  if (!holder.isConnected) {
    releasePhoto(photo);
    if (small) releasePhoto(small);
    return;
  }
  clear(holder);
  if (!small) {
    holder.append(photo.canvas);
    return;
  }
  const smallDrawn = little.status === 'fulfilled' && little.value === true;
  if (!smallDrawn) releasePhoto(small);
  holder.append(el('div', { class: 'photo-pair' },
    photoFigure(photo.canvas, PHOTO_LABEL),
    photoFigure(smallDrawn ? small.canvas : failedSquare(again), SMALL_LABEL, true)));
}

const photoAsks = new Map(); // "filter include_test" -> the reports answer in flight, shared by the reports opened together
const PRESERVED = Symbol('preserved'); // the fresh row says illegal imagery: neither the photo nor its small copy is loaded

/** The evidence photo's links from a fresh `reports` answer asked like the list on screen (its include_test), which is
 *  then dropped: { photo, thumb }, each a link or null (the report has no photo copy, or its photo has no small copy),
 *  PRESERVED when the fresh row is marked illegal imagery, or undefined when no answer holds the report. An open
 *  report is in the "open" list (or in "all" if it was closed meanwhile); a closed one in "all" (the newest 200). */
async function freshPhotoUrls(id, open, includeTest) {
  for (const filter of open ? ['open', 'all'] : ['all']) {
    const key = `${filter} ${includeTest}`;
    let ask = photoAsks.get(key);
    if (!ask) {
      ask = call({ action: 'reports', filter, include_test: includeTest });
      photoAsks.set(key, ask);
      const done = () => {
        if (photoAsks.get(key) === ask) photoAsks.delete(key);
      };
      ask.then(done, done);
    }
    const answer = await ask;
    const row = Array.isArray(answer?.reports) ? answer.reports.find((r) => r?.id === id) : undefined;
    if (row) {
      if (row.illegal_imagery === true) return PRESERVED;
      const link = (v) => (typeof v === 'string' ? v : null);
      return { photo: link(row.evidence_photo_url), thumb: link(row.evidence_thumb_url) };
    }
  }
  return undefined;
}

/** A photo link the page fetches: the Supabase project's, and in fixture mode this page's own too. */
function photoUrlOk(url) {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (FIXTURE && u.origin === location.origin) return true;
    return u.protocol === 'https:' && u.origin === new URL(SUPABASE_URL).origin;
  } catch {
    return false;
  }
}

// ── Photos, fetched and drawn from memory ──────────────────────────────────
//
// /admin's CSP allows images from this site only (img-src 'self'), so no image on the page points
// at Supabase. Each photo is fetched through connect-src, never kept in the browser's cache, sent
// with no cookies and no referrer, and drawn on a canvas straight from the fetched bytes: no blob:
// or data: link is made. A photo is released, its fetch stopped and its pixels cleared, when its
// report closes, when its list is drawn again and when the list leaves the screen (another view,
// a sign-out). A listed photo's small copy is fetched once, when its list arrives, because its link
// lasts an hour: its canvases are released the same way, and its bytes stay until the next list or
// a sign-out (see the new profile photos below).

const EVIDENCE_BOX = 256; // CSS pixels, the evidence photo's square (16rem): the whole photo inside it
const AVATAR_BOX = 96; // CSS pixels, a listed photo's square (6rem): filled by the photo's middle; a small copy's too
// The names a photo and its small copy (the thumbnail lists draw) carry when both are shown: in a report's evidence
// and in the new profile photos. A photo shown alone keeps its old place and names.
const PHOTO_LABEL = 'Photo (as shown on the profile)';
const SMALL_LABEL = 'Small photo (as shown in lists)';
const photos = new Set(); // every photo on the page, loading or drawn: { canvas, home, stop }
const photoStarts = new WeakMap(); // a listed photo's canvas -> what starts its fetch
let photoSight = null; // starts a listed photo's fetch when it nears the screen

/** A photo's canvas, empty until loadPhoto draws on it. `home` is the node the photo belongs to
 *  (an evidence photo joins the page only once drawn): releasePhotos(node) releases what node holds. */
function newPhoto(className, label, home) {
  const canvas = el('canvas', { class: className, role: 'img', 'aria-label': label, width: '0', height: '0' });
  const photo = { canvas, home: home ?? canvas, stop: null };
  photos.add(photo);
  return photo;
}

/** Fetches the photo and draws it: true once drawn, false if it was released meanwhile. Throws when
 *  the answer is not a photo (an error status, a refused fetch, bytes that do not decode). */
async function loadPhoto(photo, url, box, fill) {
  photo.stop?.abort();
  const stop = new AbortController();
  photo.stop = stop;
  let bitmap;
  try {
    bitmap = await createImageBitmap(await fetchPhoto(url, stop.signal));
  } catch (e) {
    if (stop.signal.aborted) return false;
    throw e;
  } finally {
    if (photo.stop === stop) photo.stop = null;
  }
  try {
    if (stop.signal.aborted || !photos.has(photo)) return false;
    paint(photo.canvas, bitmap, box, fill);
    return true;
  } finally {
    bitmap.close();
  }
}

/** A photo's bytes: never from or into the browser's cache, with no cookies and no referrer. Throws on an error
 *  status or a refused fetch. */
async function fetchPhoto(url, signal) {
  const res = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors', signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/** Draws bytes fetched before (a listed photo's small copy): true once drawn, false if the photo was released
 *  meanwhile. Throws on bytes that do not decode. */
async function drawPhoto(photo, blob, box, fill) {
  if (!photos.has(photo)) return false;
  const bitmap = await createImageBitmap(blob);
  try {
    if (!photos.has(photo)) return false;
    paint(photo.canvas, bitmap, box, fill);
    return true;
  } finally {
    bitmap.close();
  }
}

/** A photo shown beside its small copy, with its name under it. */
function photoFigure(content, label, small = false) {
  return el('figure', { class: cls('photo-figure', small && 'is-small') }, content, el('figcaption', { class: 'photo-caption' }, label));
}

/** A small photo's square when the photo did not load, with a way to try again. */
function failedSquare(retry) {
  return el('div', { class: 'avatar-img avatar-failed' },
    el('span', { class: 'muted' }, 'The photo did not load.'), ' ',
    el('button', { class: 'link-btn', type: 'button', onclick: retry }, 'Try again'));
}

/** Draws the bitmap on a square canvas `box` CSS pixels wide, at the screen's pixel density:
 *  filled by the photo's middle (fill), or the whole photo centred inside it. */
function paint(canvas, bitmap, box, fill) {
  const side = Math.round(box * Math.min(Math.max(window.devicePixelRatio || 1, 1), 3));
  const { width: w, height: h } = bitmap;
  canvas.width = side;
  canvas.height = side;
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  if (fill) {
    const s = Math.min(w, h);
    g.drawImage(bitmap, (w - s) / 2, (h - s) / 2, s, s, 0, 0, side, side);
  } else {
    const k = side / Math.max(w, h);
    g.drawImage(bitmap, 0, 0, w, h, (side - w * k) / 2, (side - h * k) / 2, w * k, h * k);
  }
}

/** Stops a photo's fetch and clears its pixels. */
function releasePhoto(photo) {
  photo.stop?.abort();
  photo.stop = null;
  photoSight?.unobserve(photo.canvas);
  photoStarts.delete(photo.canvas);
  photo.canvas.width = 0;
  photo.canvas.height = 0;
  photos.delete(photo);
}

/** Releases every photo `node` holds, or with no node every photo on the page. */
function releasePhotos(node) {
  for (const photo of photos) if (!node || node.contains(photo.home)) releasePhoto(photo);
}

/** Starts a listed photo's fetch once it comes within 200 pixels of the screen. */
function whenNear(photo, start) {
  if (typeof IntersectionObserver !== 'function') {
    start();
    return;
  }
  photoSight ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      photoSight.unobserve(entry.target);
      const go = photoStarts.get(entry.target);
      photoStarts.delete(entry.target);
      go?.();
    }
  }, { rootMargin: '200px 0px' });
  photoStarts.set(photo.canvas, start);
  photoSight.observe(photo.canvas);
}

// ── Takedowns and the account delete, each asked first ─────────────────────

/** The takedowns a report offers, from its target_ids: the comment, the glug, or the account
 *  (a reported person, or a comment's author or a glug's owner). */
function takedownBlock(rep) {
  const ids = rep.target_ids !== null && typeof rep.target_ids === 'object' ? rep.target_ids : {};
  const person = isId(ids.user_id);
  const comment = !person && isId(ids.comment_id);
  const glug = !person && !comment && isId(ids.log_id);
  const about = person ? 'person' : comment ? 'comment' : glug ? 'log' : rep.evidence?.kind;
  const account = person ? ids.user_id : isId(ids.author_id) ? ids.author_id : null;
  const whose = about === 'comment' ? "the author's" : about === 'log' ? "the owner's" : 'the';
  const specs = [];
  if (comment) specs.push(takedownSpec('delete_comment', ids.comment_id, rep.id));
  if (glug) specs.push(takedownSpec('clear_log_text', ids.log_id, rep.id));
  if (account) specs.push(takedownSpec('remove_avatar', account, rep.id, whose), takedownSpec('reset_name', account, rep.id, whose));
  if (person) {
    specs.push(takedownSpec('rename_collection', null, rep.id), takedownSpec('hide_collection', null, rep.id));
    const name = rep.target?.kind === 'user' ? textOf(rep.target.display_name) : null;
    specs.push(deleteAccountSpec(ids.user_id, name));
  }
  const block = el('div', { class: 'report-block' }, blockRow(rep));
  return el('div', { class: 'report-part' }, subTitle('Take down'),
    specs.length > 0 ? actionRow(specs, `report:${rep.id}`) : !block.firstChild && el('p', { class: 'muted' }, 'Nothing this report names is left to take down.'),
    block);
}

const isBlocked = (rep) => rep.target_blocked === true && reportAccount(rep) !== null;

/** Block account, or Unblock for an account that is blocked; nothing when the server cannot say (no account, or its
 *  lookup failed: target_blocked null). */
function blockRow(rep) {
  const account = reportAccount(rep);
  if (account === null || typeof rep.target_blocked !== 'boolean') return null;
  return actionRow([blockSpec(account, rep.target_blocked, rep.id)], `block:${rep.id}`);
}

/** Block and Unblock (glug-app fix series prompts 3 and 4, EXTRA.md X1), in the words of its report. */
function blockSpec(account, blocked, reportId) {
  const kind = blocked ? 'unblock_account' : 'block_account';
  return {
    kind,
    label: blocked ? 'Unblock' : 'Block account',
    ask: blocked
      ? 'Unblock this account? It can sign in again. Its profile stays private.'
      : 'Block this account? It can no longer sign in, and its records stay. Its sessions end, its notifications stop and its profile turns private.',
    primary: blocked,
    refused: "An admin's account, or your own, cannot be blocked.",
    send: () => ({ action: 'takedown', kind, target_id: account, report_id: reportId }),
    done: () => {
      showBlocked(account, !blocked, reportId);
      return '';
    },
  };
}

/** A Block or Unblock that went through: every report in the list about that account says so at once. Only the label and
 *  the button's row are drawn again, so an evidence photo, a note being typed and any other confirm stay as they are. */
function showBlocked(account, blocked, reportId) {
  if (!shell.main) return; // signed out meanwhile
  const cards = new Map([...shell.main.querySelectorAll('.report')].map((c) => [c.dataset.id, c]));
  for (const rep of state.reports?.reports ?? []) {
    if (reportAccount(rep) !== account) continue;
    rep.target_blocked = blocked;
    state.confirms.delete(`block:${rep.id}`); // it asked about the state before
    const card = cards.get(rep.id);
    if (!card) continue;
    card.querySelector('.chip-blocked').hidden = !blocked;
    const holder = card.querySelector('.report-block');
    if (!holder) continue; // folded: drawn from the row when it opens
    const active = document.activeElement;
    const inside = holder.contains(active);
    clear(holder);
    add(holder, [blockRow(rep)]);
    if (inside || (rep.id === reportId && active === document.body)) holder.querySelector('.btn')?.focus(); // the button pressed is gone
  }
  if (state.reportsBusy) loadReports(); // a list on its way may have been read before this
}

/** What each takedown says before it runs and after it ran. */
function takedownSpec(kind, target, reportId, whose = 'the') {
  const base = { kind, send: (v) => ({ action: 'takedown', kind, target_id: v.target ?? target, report_id: reportId }) };
  switch (kind) {
    case 'delete_comment':
      return { ...base, label: 'Delete the comment', ask: 'Delete this comment for everyone? Its likes and notifications go with it.', done: () => 'Comment deleted.' };
    case 'clear_log_text':
      return { ...base, label: "Clear the glug's text", ask: "Clear the glug's text? Its place goes: the restaurant's name and neighborhood.", done: () => "The glug's text is cleared." };
    case 'remove_avatar':
      return {
        ...base,
        label: `Remove ${whose} profile photo`,
        ask: `Remove ${whose} profile photo? A report that names it keeps its private copy, then the photo is cleared and its file deleted.`,
        done: (a) => (a.object_removed === false ? 'Photo cleared. Its file is queued and will be deleted within the hour. Press Remove again to try now.' : 'Photo removed.'),
      };
    case 'reset_name':
      return { ...base, label: `Reset ${whose} display name`, ask: `Reset ${whose} display name? It becomes "Member".`, done: () => 'Display name reset.' };
    case 'rename_collection':
      return {
        ...base,
        label: 'Rename a collection',
        ask: "Rename one of this person's collections. Type its id and the new name.",
        fields: [{ key: 'target', label: 'Collection id', max: 36 }, { key: 'value', label: `New name, 1 to ${NAME_MAX} characters`, max: NAME_MAX }],
        check: (v) => (!isId(v.target.trim()) ? "Type the collection's id." : v.value.trim().length < 1 || v.value.trim().length > NAME_MAX ? `The new name needs 1 to ${NAME_MAX} characters.` : null),
        send: (v) => ({ action: 'takedown', kind, target_id: v.target.trim(), report_id: reportId, value: v.value.trim() }),
        done: () => 'Collection renamed.',
      };
    case 'hide_collection':
      return {
        ...base,
        label: 'Hide a collection',
        ask: "Hide one of this person's collections: it becomes private. Type its id.",
        fields: [{ key: 'target', label: 'Collection id', max: 36 }],
        check: (v) => (!isId(v.target.trim()) ? "Type the collection's id." : null),
        send: (v) => ({ action: 'takedown', kind, target_id: v.target.trim(), report_id: reportId }),
        done: () => 'Collection hidden.',
      };
    default:
      return null;
  }
}

/** The account delete: the person's display name typed to confirm (DELETE for an account with none). */
function deleteAccountSpec(userId, name) {
  const word = name ?? 'DELETE';
  return {
    kind: 'delete_account',
    label: 'Delete account',
    ask: `Delete ${name ?? 'this account'}? Everything the app's own delete removes goes now, and the account's photos are swept. Reports about them stay. This cannot be undone.`,
    fields: [{ key: 'typed', label: name ? `Type the display name, ${name}, to confirm` : 'Type DELETE to confirm', max: 200, match: word }],
    send: () => ({ action: 'delete_account', user_id: userId }),
    done: (a) => (a.swept === false
      ? 'Account deleted. Its photos were not swept just now: the queued sweep and the hourly one remove them.'
      : `Account deleted. Photos removed: ${int(a.photos_removed)}. Photos left: ${int(a.photos_left)}.`),
  };
}

/** delete_account's 409 (DeleteAccountRefused): a report marked illegal imagery about the account keeps its evidence. */
function evidenceKeptText(b) {
  const until = typeof b?.kept_until === 'string' && Number.isFinite(Date.parse(b.kept_until)) ? dateYear(b.kept_until) : null;
  return [
    'Not deleted.',
    // no date yet while no such report has been closed
    until
      ? `A report marked illegal imagery about this account keeps its evidence until ${until}. Delete the account only after that.`
      : 'A report marked illegal imagery about this account keeps its evidence.',
    b?.held === true && 'The report is on legal hold: delete the account only after the hold is lifted.',
    b?.open === true && 'A report is still open: its 13 months start when it is closed.',
  ].filter(Boolean).join(' ');
}

const HOLD_NOTE = 'Who asked, and their reference (for example the police department and case number)';
const LIFT_ASK = 'Lift the legal hold? If this report was closed more than its keeping time ago (90 days, or 13 months for illegal imagery), its evidence will be deleted within the hour.';

/** The legal hold (glug-app fix series prompt 2): law enforcement asked Glug to keep a report's evidence. Put on hold
 *  or lifted, on any report, with an optional note; lifting asks first. The answer is the report, which replaces its
 *  card (an open Close form keeps its draft, from state.drafts). */
function holdSpec(rep, card) {
  const held = typeof rep.legal_hold_at === 'string';
  return {
    kind: held ? 'lift_legal_hold' : 'legal_hold',
    label: held ? 'Lift legal hold' : 'Put on legal hold',
    ask: held ? LIFT_ASK : null,
    noteLabel: HOLD_NOTE,
    primary: !held, // putting on hold removes nothing
    send: () => ({ action: 'legal_hold', report_id: rep.id, hold: !held }),
    done: (a) => {
      replaceReport(card(), keepReport(a?.report));
      return '';
    },
  };
}

/** A row of action buttons, each opening its own confirm under the row (one at a time). `key` names the row: the
 *  confirm open in it is kept in state.confirms as it stands (what is typed, a send on its way) and put back into
 *  every redraw (the switch, Refresh, Open/All, a view change, the photos list drawn again) until it is closed
 *  (Cancel, its button, another action in the row, signing out) or sent: a confirm that went through shows its answer
 *  until Done or the next redraw. While a send is on its way the row's buttons wait with it. A closed confirm opens
 *  empty. */
function actionRow(specs, key) {
  const slot = el('div', { class: 'action-slot' });
  const kept = typeof key === 'string'; // a row without a key keeps nothing
  const shut = () => {
    for (const b of buttons) b.setAttribute('aria-expanded', 'false');
    clear(slot);
    if (kept) state.confirms.delete(key);
  };
  const show = (b, kind, panel) => {
    for (const other of buttons) other.setAttribute('aria-expanded', 'false');
    clear(slot);
    b.setAttribute('aria-expanded', 'true');
    panel.close = () => {
      shut();
      b.focus();
    };
    panel.lock = (on) => {
      for (const x of buttons) x.disabled = on;
    };
    panel.keep = () => {
      if (kept) state.confirms.set(key, { kind, panel });
    };
    panel.sent = () => {
      if (kept && state.confirms.get(key)?.panel === panel) state.confirms.delete(key);
    };
    slot.append(panel.node);
    panel.lock(panel.sending);
    if (kept) state.confirms.set(key, { kind, panel });
  };
  const buttons = specs.map((spec) => {
    const b = el('button', { class: 'btn', type: 'button', 'aria-expanded': 'false' }, spec.label);
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-expanded') === 'true') {
        shut();
        return;
      }
      show(b, spec.kind, confirmPanel(spec));
      slot.querySelector('input, textarea')?.focus();
    });
    return b;
  });
  const open = kept ? state.confirms.get(key) : undefined;
  const was = open ? specs.findIndex((spec) => spec.kind === open.kind) : -1;
  if (was >= 0) show(buttons[was], open.kind, open.panel); // open before the redraw: the same panel, as it stands
  return el('div', { class: 'actions' }, el('div', { class: 'action-row' }, buttons), slot);
}

const sameText = (a, b) => a.trim().normalize('NFC') === b.trim().normalize('NFC');

/** The confirm: what the action does, any value it needs, an optional note, then the button that sends it. Its
 *  `close`, `lock`, `keep` and `sent` are set by the row that shows it, and set again whenever a redraw puts the panel
 *  into a new row. A panel used again after a send went through (typed in, or sent again) is kept again. */
function confirmPanel(spec) {
  const panel = { node: null, sending: false, close: () => {}, lock: () => {}, keep: () => {}, sent: () => {} };
  const msg = el('p', { class: 'form-msg', role: 'status', 'aria-live': 'polite' });
  const inputs = (spec.fields ?? []).map((f) => ({
    ...f,
    node: el('input', { class: 'input', type: 'text', name: f.key, maxlength: f.max, autocomplete: 'off', spellcheck: 'false' }),
  }));
  const noteBox = el('textarea', { class: 'input note-input', name: 'note', maxlength: NOTE_MAX, rows: '2' });
  const go = el('button', { class: spec.primary ? 'btn btn-primary' : 'btn btn-danger', type: 'button' }, spec.label);
  const cancel = el('button', { class: 'btn', type: 'button', onclick: () => panel.close() }, 'Cancel');
  const matched = () => inputs.every((f) => f.match === undefined || sameText(f.node.value, f.match));
  for (const f of inputs) {
    f.node.addEventListener('input', () => {
      panel.keep();
      go.disabled = panel.sending || !matched();
    });
  }
  noteBox.addEventListener('input', () => panel.keep());
  go.disabled = !matched();
  go.addEventListener('click', async () => {
    const values = Object.fromEntries(inputs.map((f) => [f.key, f.node.value]));
    msg.classList.remove('is-error');
    const wrong = spec.check?.(values);
    if (wrong) {
      msg.textContent = wrong;
      msg.classList.add('is-error');
      return;
    }
    const body = spec.send(values);
    const typedNote = noteBox.value.trim();
    if (typedNote) body.note = typedNote;
    let kept = false; // refused while evidence is kept: what is typed stays, and only typing arms the button again
    panel.sending = true;
    panel.keep();
    panel.lock(true);
    go.disabled = true;
    cancel.disabled = true;
    msg.textContent = 'Sending';
    try {
      msg.textContent = spec.done(await call(body));
      cancel.textContent = 'Done';
      panel.sent(); // a redraw no longer puts it back
    } catch (e) {
      if (e instanceof SignedOut) return;
      if (e.status === 403 && e.code !== 'refused') {
        renderNotAdmin();
        return;
      }
      if (e.status === 404 && e.code === 'not_found') msg.textContent = 'Already gone.';
      else if (e.status === 403) msg.textContent = spec.refused ?? 'Not allowed for this account.';
      else if (e.status === 409 && e.code === 'evidence_kept') {
        kept = true;
        msg.classList.add('is-error');
        msg.textContent = evidenceKeptText(e.body);
      } else {
        msg.classList.add('is-error');
        msg.textContent = e.status === 0 || e.status >= 500
          ? `The server did not confirm it (${errorText(e)}). Check before you try again.`
          : `That did not go through (${errorText(e)}).`;
      }
    } finally {
      panel.sending = false;
      panel.lock(false);
      go.disabled = kept || !matched();
      cancel.disabled = false;
    }
  });
  panel.node = el('div', { class: 'confirm', role: 'group', 'aria-label': spec.label },
    spec.ask && el('p', { class: 'confirm-ask' }, spec.ask),
    inputs.map((f) => el('label', { class: 'field' }, f.label, f.node)),
    el('label', { class: 'field' }, spec.noteLabel ?? 'Note', el('span', { class: 'hint' }, `Optional, at most ${int(NOTE_MAX)} characters.`), noteBox),
    el('div', { class: 'action-row' }, go, cancel),
    msg);
  return panel;
}

// ── Closing a report ───────────────────────────────────────────────────────

// docs/claude/moderation.md in glug-app, "IF A REPORT MAY BE ILLEGAL IMAGERY", word for word (the five steps in plain
// words, fix series S3e, 22 Dec 2026; steps 2 and 3 revised 23 Dec 2026, fix series prompt 2: 13 months, the legal
// hold, Mark open; step 4 revised 24 Dec 2026: Block account; step 3 revised 25 Dec 2026: who the account was; the technical notes stay in that file). A string is text, ['b', text] bold,
// ['a', url] a link.
const ILLEGAL_HEAD = 'If a report may be illegal imagery (child sexual abuse material): read this first';
const ILLEGAL_INTRO = 'This is an operating checklist for the two founders, not legal advice. When in doubt, stop after step 2 and call a lawyer before anything else.';
const ILLEGAL_STEPS = [
  [['b', "Do not copy, download, screenshot, forward or show the image to anyone"], ", Glug's team included, and look at it no longer than it takes to decide. Do not ask the person who reported it for more. Do not tell the reported person."],
  [['b', "Preserve it."], " In /admin, open the report and close it with \"Illegal imagery\" ticked. Glug then keeps its record of what was reported and its private copy of the photo for 13 months after the report was last closed, and deletes them after that (every other closed report loses them 90 days after it is closed). US law (18 U.S.C. § 2258A, as amended by the REPORT Act of 2024) asks a provider to keep what it reported for one year from its report to NCMEC (step 3), which comes after this close: do not delete the report, the evidence or the account's records by hand meanwhile. If law enforcement asks Glug to keep them longer, put the report on legal hold in /admin: a report on legal hold keeps everything until a founder lifts the hold."],
  [['b', "Report it to NCMEC's CyberTipline"], ", as soon as reasonably possible: ", ['a', CYBERTIPLINE], " (or 1-800-843-5678). A provider in the US that learns of apparent child sexual abuse material on its service must report it there (18 U.S.C. § 2258A). Give what the report and its evidence say (the account's id, its phone number or email, when it was made, the time of its last sign-in and, if known, the internet address that sign-in last came from with its time, the display name, when the photo was set, when it was reported). Then put the CyberTipline report number on the report: a closed report has no note field, so in /admin press Mark open, then close the report again with \"Illegal imagery\" ticked and the number in the note. Opening it again keeps its record of what was reported, its private copy of the photo and its mark, and the 13 months of step 2 start again from this close."],
  [['b', "Then remove it from the app"], ": in /admin, take the profile photo down (Glug makes its private copy first, then takes the photo off the profile and deletes it; if the file cannot be deleted at once, Glug deletes it within the hour, or press Remove again), and block the account (Block account): it can no longer sign in, and its records stay. Delete the account only after the 13 months are over and no legal hold is on the report."],
  ["If the image arrived another way than a report (a founder saw it), file a report on the person from the app first so the evidence is taken, then follow steps 2 to 4."],
];

function cyberTipLink() {
  return el('a', { href: CYBERTIPLINE, target: '_blank', rel: 'noopener noreferrer' }, CYBERTIPLINE);
}

function illegalSteps() {
  const part = (p) => {
    if (typeof p === 'string') return p;
    if (p[0] === 'b') return el('strong', {}, p[1]);
    return cyberTipLink();
  };
  return el('div', { class: 'illegal-steps' },
    el('p', { class: 'illegal-head' }, ILLEGAL_HEAD),
    el('p', {}, ILLEGAL_INTRO),
    el('ol', {}, ILLEGAL_STEPS.map((step) => el('li', {}, step.map(part)))));
}

/** close_report with a note, after marking it illegal imagery when ticked; the answer is the closed report. What is
 *  typed and ticked stays in state.drafts, so every redraw (the switch, Refresh, Open/All, a view change) draws it
 *  again; it goes once the close goes through as typed, or at sign-out. */
function closeForm(rep, node) {
  const key = `close:${rep.id}`;
  const draft = state.drafts.get(key);
  const noteBox = el('textarea', { class: 'input note-input', name: 'note', maxlength: NOTE_MAX, rows: '2', 'data-draft': `${key}:note` });
  const illegal = el('input', { type: 'checkbox', 'data-draft': `${key}:illegal` });
  noteBox.value = draft?.note ?? '';
  illegal.checked = draft?.illegal === true;
  const keep = () => {
    if (noteBox.value === '' && !illegal.checked) state.drafts.delete(key);
    else state.drafts.set(key, { note: noteBox.value, illegal: illegal.checked });
  };
  noteBox.addEventListener('input', keep);
  illegal.addEventListener('change', keep);
  const go = el('button', { class: 'btn btn-primary', type: 'button' }, 'Close the report');
  const saving = state.reportsSaving.get(rep.id); // drawn again while its close waits for the answer
  if (saving) {
    go.disabled = true;
    if (saving === 'close') go.textContent = 'Closing';
  }
  const msg = el('p', { class: 'form-msg is-error', role: 'alert', hidden: true });
  go.addEventListener('click', () => closeReport(node, rep, noteBox.value, illegal.checked, go, msg));
  return el('div', { class: 'report-part close-form', role: 'group', 'aria-label': 'Close the report' },
    subTitle('Close the report'),
    el('label', { class: 'field' }, 'Closing note',
      el('span', { class: 'hint' }, `Optional, at most ${int(NOTE_MAX)} characters. For illegal imagery, the CyberTipline report number.`), noteBox),
    el('div', { class: 'illegal' },
      el('label', { class: 'pick illegal-pick' }, illegal,
        el('span', {}, 'Illegal imagery (preserve the evidence, report to NCMEC first)',
          el('span', { class: 'hint' }, 'The evidence is kept for 13 months after the report is closed (longer on legal hold).'))),
      el('p', { class: 'illegal-link' }, 'NCMEC CyberTipline: ', cyberTipLink()),
      illegalSteps()),
    el('div', { class: 'action-row' }, go),
    msg);
}

async function closeReport(node, rep, noteText, illegal, button, msg) {
  state.reportsSaving.set(rep.id, 'close');
  button.disabled = true;
  button.textContent = 'Closing';
  msg.hidden = true;
  const body = { action: 'close_report', report_id: rep.id, illegal };
  const typed = noteText.trim();
  if (typed) body.note = typed;
  let report;
  try {
    ({ report } = await call(body));
  } catch (e) {
    state.reportsSaving.delete(rep.id);
    if (e instanceof SignedOut) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    if (e.status === 0 || e.status === 404 || e.status >= 500 || !button.isConnected) {
      // the mark and the close can apply before an error, so reload the list (as when this form was drawn again meanwhile)
      state.reportsNotice = `The server did not confirm that change (${errorText(e)}). The list has been reloaded.`;
      loadReports();
      return;
    }
    button.disabled = false;
    button.textContent = 'Close the report';
    msg.textContent = `That did not save (${errorText(e)}).`;
    msg.hidden = false;
    return;
  }
  state.reportsSaving.delete(rep.id);
  const draft = state.drafts.get(`close:${rep.id}`);
  if (draft && draft.note === noteText && draft.illegal === illegal) state.drafts.delete(`close:${rep.id}`); // sent as typed
  replaceReport(node, keepReport(report));
}

/** The answer's row goes into the list on screen, and the report's card on screen (the one acted on, or the one a
 *  redraw drew since) is drawn again from it. The counts move by what the list's own copy said, so a list loaded while
 *  the action waited (the switch, Refresh, Open/All) changes only if it held the report, and as it held it. While a
 *  load is on its way (its answer could undo this one), or when the list does not hold the report, the list is asked
 *  for again, so the page ends as the server and the switch say. */
function replaceReport(node, report) {
  if (!shell.main) return; // signed out meanwhile
  if (report === null || typeof report !== 'object') {
    loadReports();
    return;
  }
  const r = state.reports;
  const i = r ? r.reports.findIndex((x) => x.id === report.id) : -1;
  if (i >= 0) {
    const was = r.reports[i];
    r.reports[i] = report;
    if (was.reviewed_at === null && report.reviewed_at !== null) {
      r.open_count = Math.max(0, r.open_count - 1);
      if (was.overdue) r.overdue_count = Math.max(0, r.overdue_count - 1);
    } else if (was.reviewed_at !== null && report.reviewed_at === null) {
      r.open_count += 1;
      if (report.overdue) r.overdue_count += 1;
    }
  }
  if (i < 0 || state.reportsBusy) loadReports();
  const card = node.isConnected ? node : [...shell.main.querySelectorAll('.report')].find((c) => c.dataset.id === report.id);
  if (card && i >= 0) {
    const active = document.activeElement;
    const inside = card.contains(active);
    const typing = inside ? focusedDraft() : null;
    releasePhotos(card);
    const fresh = reportCard(report);
    card.replaceWith(fresh);
    // focus where it was: a field typed in on this card, if the new card still has it, else this card's toggle (the
    // button pressed is gone); a field being typed in elsewhere keeps it
    if (!refocus(typing, fresh) && (inside || (card === node && active === document.body))) fresh.querySelector('.report-toggle')?.focus();
  }
  writeReportsSummary();
  updateChrome();
}

/** review_report answers the authoritative row: the card is replaced with it. Only Mark open uses it now. */
async function review(node, rep, reviewed, button, error) {
  const label = button.textContent;
  state.reportsSaving.set(rep.id, 'review');
  button.disabled = true;
  button.textContent = 'Saving';
  error.hidden = true;
  let report;
  try {
    ({ report } = await call({ action: 'review_report', report_id: rep.id, reviewed }));
  } catch (e) {
    state.reportsSaving.delete(rep.id);
    if (e instanceof SignedOut) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    if (e.status === 0 || e.status === 404 || e.status >= 500 || !button.isConnected) {
      // The stamp can apply before an error (ADMIN_DASHBOARD.md section 9), so reload the list (as when it was drawn again meanwhile).
      state.reportsNotice = `The server did not confirm that change (${errorText(e)}). The list has been reloaded.`;
      loadReports();
      return;
    }
    button.disabled = false;
    button.textContent = label;
    error.textContent = `That did not save (${errorText(e)}).`;
    error.hidden = false;
    return;
  }
  state.reportsSaving.delete(rep.id);
  replaceReport(node, keepReport(report));
}

// ── New profile photos ─────────────────────────────────────────────────────

function avatarsCard() {
  shell.avatars = el('div', { class: 'stack' });
  drawAvatars();
  return card('New profile photos', shell.avatars);
}

function drawAvatars() {
  const holder = shell.avatars;
  if (!holder) return;
  const typing = focusedDraft(); // a Remove photo note being typed in keeps its focus
  releasePhotos(holder);
  clear(holder);
  const a = state.avatars;
  if (state.avatarsError) holder.append(problem(`The new profile photos did not load (${errorText(state.avatarsError)}).`, loadAvatars));
  if (!a) {
    if (!state.avatarsError) holder.append(loading());
    return;
  }
  // "Hide test accounts" on leaves a test account's photo out. toggleTest's loadReports() draws the Reports view
  // again when its answer lands, and this list with it.
  const list = Array.isArray(a.avatars)
    ? a.avatars.filter((x) => x !== null && typeof x === 'object' && (state.includeTest || x.is_test !== true))
    : [];
  holder.append(note(`The profile photos set in the last ${plural(a.days, 'day', 'days')} that are someone's photo now, newest first. A photo goes live as soon as it is set.`));
  holder.append(list.length > 0 ? el('ul', { class: 'avatars' }, list.map(avatarItem)) : empty('No new profile photos.'));
  refocus(typing, holder);
}

/** A row of the list: its photo, and beside it the photo's small copy when the list brought one (both named), then
 *  who set it and when, and Remove photo. A row without a small copy looks as it did before. */
function avatarItem(x) {
  const pic = el('div', { class: 'avatar-pic' });
  const small = thumbs.get(thumbKey(x));
  if (small) {
    const photoSlot = el('div', {});
    const smallSlot = el('div', {});
    pic.append(el('div', { class: 'photo-pair' }, photoFigure(photoSlot, PHOTO_LABEL, true), photoFigure(smallSlot, SMALL_LABEL, true)));
    listedPhoto(photoSlot, x.url);
    showSmallPhoto(smallSlot, small);
  } else listedPhoto(pic, x.url);
  const name = textOf(x.display_name);
  return el('li', { class: cls('avatar', small && 'has-thumb') }, pic,
    el('div', { class: 'avatar-text' },
      el('p', { class: 'avatar-name' }, name ?? 'No name', x.is_test === true && [' ', el('span', { class: 'chip' }, 'test account')]),
      el('p', { class: 'avatar-when' }, `Set ${stamp(x.changed_at)}`),
      isId(x.user_id) && actionRow([{ ...takedownSpec('remove_avatar', x.user_id, undefined), label: 'Remove photo' }], `avatar:${x.user_id}:${x.url}`)));
}

function listedPhoto(slot, url) {
  if (photoUrlOk(url)) showListedPhoto(slot, url);
  else slot.append(el('span', { class: 'muted' }, NA));
}

/** A listed photo, drawn once it nears the screen. If it does not load, its square says so. */
function showListedPhoto(pic, url) {
  releasePhotos(pic);
  clear(pic);
  const photo = newPhoto('avatar-img', 'Profile photo');
  pic.append(photo.canvas);
  whenNear(photo, () => {
    loadPhoto(photo, url, AVATAR_BOX, true).catch(() => {
      if (!photos.has(photo)) return;
      releasePhoto(photo);
      clear(pic);
      pic.append(failedSquare(() => showListedPhoto(pic, url)));
    });
  });
}

// Each row's small copy (its thumbnail: thumb_url, admin-dashboard v28) comes as a link signed for an hour. It is
// used once, when the list arrives: taken out of the answer, which never keeps it, and fetched at once. Only the
// fetched bytes stay, for every drawing of this list (the switch, a reports answer, a view change), until the next
// list arrives (Refresh) or a sign-out. A small copy that did not load says so in its square, and its Try again asks
// for the list again, which brings new links.
const thumbs = new Map(); // "user id url" (each upload gets a new path, so the url names the photo) -> { stop, bytes }
const thumbKey = (x) => `${x.user_id} ${x.url}`;

function takeThumbs(answer) {
  dropThumbs();
  for (const x of Array.isArray(answer?.avatars) ? answer.avatars : []) {
    if (x === null || typeof x !== 'object') continue;
    const link = x.thumb_url;
    delete x.thumb_url;
    if (!photoUrlOk(link)) continue; // none: a photo from before the thumbnails
    const stop = new AbortController();
    const bytes = fetchPhoto(link, stop.signal);
    bytes.catch(() => {}); // said in its square when drawn, and nowhere else
    thumbs.set(thumbKey(x), { stop, bytes });
  }
}

function dropThumbs() {
  for (const t of thumbs.values()) t.stop.abort();
  thumbs.clear();
}

/** A row's small copy, drawn from the bytes fetched when the list arrived; drawn again with the list, never asked again. */
function showSmallPhoto(slot, small) {
  const photo = newPhoto('avatar-img', 'Small profile photo');
  slot.append(photo.canvas);
  small.bytes.then((blob) => drawPhoto(photo, blob, AVATAR_BOX, true)).catch(() => {
    if (!photos.has(photo)) return;
    releasePhoto(photo);
    clear(slot);
    slot.append(failedSquare(() => loadAvatars()));
  });
}

// ── Overview ────────────────────────────────────────────────────────────────

const NEW_IN_7_DAYS = new Set(['totalUsers', 'onboarded', 'logsTotal', 'menuScans', 'bottleScans', 'wantToTry', 'catalogSize', 'mintsPendingReview']);
const VS_PRIOR_7_DAYS = new Set(['active7d', 'logs7d', 'menuRows30d']);

/** A tile's `better` ("up" or "down", ADMIN_DASHBOARD.md 6.1a) says which way its
 *  7-day change is good news. Zero, no value or no `better` stays muted. */
function changeTone(t) {
  if (!isNum(t.change7d) || t.change7d === 0 || (t.better !== 'up' && t.better !== 'down')) return null;
  return (t.change7d > 0) === (t.better === 'up') ? 'is-better' : 'is-worse';
}

function overviewTile(t) {
  const isPct = /Pct30d$/.test(t.key);
  // only the signed number takes the colour; the sign stays, so colour is never the only signal
  const change = isNum(t.change7d) && el('span', { class: cls('change', changeTone(t)) }, signed(t.change7d, isPct ? 1 : 0));
  let sub;
  if (!change) sub = t.key === 'active30d' ? null : `7-day change: ${NA}`;
  else if (isPct) sub = [change, ' points against the 7 days before'];
  else if (NEW_IN_7_DAYS.has(t.key)) sub = [change, ' in the last 7 days'];
  else if (VS_PRIOR_7_DAYS.has(t.key)) sub = [change, ' against the 7 days before'];
  else sub = ['7-day change: ', change];
  return { label: t.label, value: isPct ? pct(t.value) : int(t.value), sub };
}

function viewOverview(m) {
  const s = m.sheet;
  const allDays = Array.isArray(s.trends.allDays) ? s.trends.allDays : null; // every day since the first sign-up
  const days = allDays ?? s.trends.days;
  return [
    intro(`The figures of the glug dashboard sheet. It counts profiles, and a person is active on a day they did something in Glug: a glug, a scan, a like, a comment, a follow, a want to try or a collection add.${scopeNote(m)}`),
    card('Totals', tiles(s.overview.tiles.map(overviewTile))),
    card('Daily trends', grid(2,
      chartCard({
        id: 'overview-people', title: 'People per day', x: 'day', points: days,
        series: [{ label: 'Active users', value: (d) => d.activeUsers }, { label: 'Sign-ups', value: (d) => d.signups }],
      }),
      chartCard({
        id: 'overview-actions', title: 'Glugs and scans per day', x: 'day', points: days,
        series: [
          { label: 'Glugs', value: (d) => d.logs },
          { label: 'Wine list scans', value: (d) => d.menuScans },
          { label: 'Bottle scans', value: (d) => d.bottleScans },
        ],
      })),
      !allDays && note('The sheet keeps the last 30 days.')),
  ];
}

// ── Investors ───────────────────────────────────────────────────────────────

const ratio = (v) => (isNum(v) ? v.toFixed(2) : NA);
const sentence = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);
const BASIS_LABELS = { 'deleted-accounts': 'deleted accounts', logs: 'glugs' };

const INVESTOR_FIGURES = [
  ['totalUsers', 'Total users', int],
  ['avgWeeklySignups4w', 'Sign-ups per week, 4-week average', ratio],
  ['weeklyUserGrowthRate4w', 'Weekly user growth, 4-week average', share],
  ['waitlistSize', 'Waitlist', int],
  ['wau', 'Weekly active users', int],
  ['dauMau', 'DAU / MAU', share],
  ['week1Retention', 'Week 1 retention', share],
  ['week4Retention', 'Week 4 retention', share],
  ['scansPerWau', 'Scans per weekly active user', ratio],
  ['logsPerWau', 'Glugs per weekly active user', ratio],
  ['venuesReached', 'Venues reached', int],
  ['restaurantLogShare', 'Glugs with a venue', share],
  ['accountsDeleted', 'Accounts deleted', int],
];

function viewInvestors(m) {
  const inv = m.admin.investor;
  const basisNote = inv.basis === 'activity'
    ? 'Active users are counted by activity until the app sends events, then by events.'
    : 'Active users are counted by events.';
  return [
    intro(`${basisNote} As of ${dayYear(inv.asOf)}.${scopeNote(m)}`),
    el('div', { class: 'tiles tiles-figures' }, INVESTOR_FIGURES.map(([key, label, format]) => {
      const f = inv[key];
      if (!f) return null;
      return el('div', { class: 'tile' },
        el('div', { class: 'tile-label' }, label),
        el('div', { class: 'tile-value' }, format(f.value)),
        el('div', { class: 'tile-basis' }, `Basis: ${BASIS_LABELS[f.basis] ?? f.basis}`),
        el('div', { class: 'tile-sub' }, sentence(prettyDates(f.window))),
        f.note && el('div', { class: 'tile-sub' }, sentence(prettyDates(f.note))));
    })),
  ];
}

// ── Growth ──────────────────────────────────────────────────────────────────

function within(w) {
  return `${share(w.share)} (${int(w.hit)} of ${int(w.eligible)})`;
}

function viewGrowth(m) {
  const g = m.admin.growth;
  const w = g.waitlist;
  const itj = w.invitedToJoined;
  const a = m.admin.activation;
  const f = m.sheet.funnel;
  const thisWeek = g.signupsByWeek.at(-1);
  return [
    intro(`A user is a verified sign-up.${scopeNote(m)}`),
    card('Sign-ups',
      tiles([
        { label: 'Total users', value: int(g.totalUsers) },
        { label: 'First sign-up', value: dayYear(g.firstSignupDate) },
        thisWeek && { label: thisWeek.partial ? 'This week so far' : 'This week', value: int(thisWeek.signups) },
      ]),
      grid(2,
        chartCard({
          id: 'growth-weekly', title: 'Sign-ups per week', x: 'week', type: 'bar', points: g.signupsByWeek,
          series: [{ label: 'Sign-ups', value: (p) => p.signups }],
        }),
        chartCard({
          id: 'growth-total', title: 'Total users', x: 'week', points: g.signupsByWeek,
          series: [{ label: 'Total users', value: (p) => p.cumulative }],
        }))),
    card('Waitlist',
      tiles([
        { label: 'On the waitlist', value: int(w.total), sub: `Leaves out ${plural(w.excludedBackfilled, 'backfill row', 'backfill rows')}` },
        { label: 'Invited or joined', value: int(itj.invited) },
        { label: 'Joined', value: int(itj.joined) },
        { label: 'Invited who joined', value: share(itj.conversion) },
        { label: 'Days from invite to join', value: dec(itj.medianDays, 2), sub: `Median of ${plural(itj.medianBasis, 'row', 'rows')}` },
      ]),
      grid(3,
        breakdown('By status', [
          ['New', w.byStatus.new], ['Approved', w.byStatus.approved], ['Invited', w.byStatus.invited],
          ['Joined', w.byStatus.joined], ['Declined', w.byStatus.declined],
        ], w.total),
        breakdown('By source', [['Website', w.bySource.website], ['App', w.bySource.app], ['Not recorded', w.bySource.unknown]], w.total),
        breakdown('By platform', [['iOS', w.byPlatform.ios], ['Android', w.byPlatform.android], ['Unknown', w.byPlatform.unknown]], w.total)),
      note('The source is recorded from Nov 2, 2026, so earlier rows show as not recorded.'),
      chartCard({
        id: 'growth-waitlist', title: 'Waitlist joins per week', x: 'week', type: 'bar', points: w.joinsByWeek,
        series: [{ label: 'Joins', value: (p) => p.joins }],
        extra: (p) => [`Website: ${int(p.website)}`, `App: ${int(p.app)}`, `Not recorded: ${int(p.unknown)}`],
      })),
    card('Activation',
      tiles([
        { label: 'Users', value: int(a.users) },
        { label: 'Onboarded', value: share(a.onboarded.share), sub: `${int(a.onboarded.users)} of ${int(a.users)}` },
      ]),
      staticTable(['', 'Within 1 day', 'Within 7 days', 'Users who have', 'Median time to it'], [
        ['First scan', within(a.firstScan.within1Day), within(a.firstScan.within7Days), int(a.firstScan.users), hours(a.firstScan.medianHours)],
        ['First glug', within(a.firstLog.within1Day), within(a.firstLog.within7Days), int(a.firstLog.users), hours(a.firstLog.medianHours)],
      ]),
      note('Within 1 day counts only users who signed up at least a day ago, and within 7 days at least a week ago. The median leaves out users who have not done it yet.')),
    card('Funnel',
      dataTable({
        id: 'funnel-steps',
        rows: f.steps,
        columns: [
          { key: 'label', label: 'Step' },
          { key: 'users', label: 'Users', num: true, bar: true, fmt: int },
          { key: 'pctOfPrev', label: 'Of the step before', num: true, fmt: pct },
          { key: 'pctOfSignups', label: 'Of sign-ups', num: true, fmt: pct },
          { key: 'medianDaysFromSignup', label: 'Median days from sign-up', num: true, fmt: (v) => dec(v, 2) },
        ],
      }),
      note('From the sheet, which counts profiles. Every step is measured from sign-up, and the steps come in any order: many people scan a bottle before a wine list.'),
      subTitle('Weekly cohorts'),
      dataTable({
        id: 'funnel-cohorts',
        rows: f.cohorts,
        columns: [
          { key: 'weekStart', label: 'Week of', fmt: day },
          { key: 'signups', label: 'Sign-ups', num: true, fmt: int },
          { key: 'onboarded', label: 'Onboarded', num: true, fmt: int },
          { key: 'firstMenuScan', label: 'Wine list scan', num: true, fmt: int },
          { key: 'firstBottleScan', label: 'Bottle scan', num: true, fmt: int },
          { key: 'firstLog', label: 'First glug', num: true, fmt: int },
          { key: 'secondLog', label: 'Second glug', num: true, fmt: int },
          { key: 'thirdLog', label: 'Third glug', num: true, fmt: int },
        ],
      })),
  ];
}

// ── Engagement ──────────────────────────────────────────────────────────────

function viewEngagement(m) {
  const e = m.admin.engagement;
  const latest = e.latest;
  const sessions = e.sessions;
  const so = m.admin.social;
  const pf = m.admin.platform;
  const events = hasEvents(m);
  const activityRow = ['By activity', int(latest.activity.dau), int(latest.activity.wau), int(latest.activity.mau), share(latest.activity.dauMau)];
  const eventsRow = events
    ? ['By events', int(latest.events.dau), int(latest.events.wau), int(latest.events.mau), share(latest.events.dauMau)]
    : ['By events', { span: 4, text: byBuilds(m) ? buildsEmptyLine() : EVENTS_PENDING, cls: 'pending-cell' }];
  const daily = events
    ? [{ label: 'Active by events', value: (d) => d.activeByEvents, style: 0 }, { label: 'Active by activity', value: (d) => d.activeByActivity, style: 1 }]
    : [{ label: 'Active by activity', value: (d) => d.activeByActivity, style: 1 }];

  return [
    intro(`By events, a user is active on a day the app was open. By activity, on a day they did something in Glug: a glug, a scan, a like, a comment, a follow, a want to try or a collection add.${scopeNote(m)}`),
    card(`Active users, as of ${dayYear(m.admin.scope.asOf)}`,
      staticTable(['', 'DAU', 'WAU', 'MAU', 'DAU / MAU'], [eventsRow, activityRow]),
      chartCard({
        id: 'engagement-daily', title: 'Daily active users', x: 'day', points: e.daily, series: daily, legend: true,
        notes: events ? [] : [noEvents(m, 'Active by events')],
      })),
    card('Sessions', events
      ? [
        tiles([
          { label: 'Event rows', value: int(sessions.eventRows) },
          { label: 'Sessions', value: int(sessions.sessionsTotal) },
          { label: 'Sessions measured', value: int(sessions.sessionsMeasured), sub: 'An app open, then the app in the background' },
          { label: 'Median session', value: duration(sessions.medianSessionSeconds) },
        ]),
        chartCard({
          id: 'engagement-sessions', title: 'Sessions per week', x: 'week', type: 'bar', points: sessions.byWeek,
          series: [{ label: 'Sessions', value: (p) => p.sessions }],
          extra: (p) => [`People: ${int(p.users)}`, `Sessions each: ${dec(p.sessionsPerUser, 2)}`],
        }),
      ]
      : noEvents(m)),
    card(`Screen views, last ${e.screenViews.windowDays} days`, events
      ? dataTable({
        id: 'screen-views',
        rows: e.screenViews.byScreen,
        emptyText: 'No screen views in the last 30 days.',
        columns: [
          { key: 'screen', label: 'Screen', wrap: true },
          { key: 'views', label: 'Views', num: true, bar: true, fmt: int },
          { key: 'users', label: 'People', num: true, fmt: int },
        ],
      })
      : noEvents(m)),
    card(`Social, ${prettyDates(so.window)}`,
      tiles([
        { label: 'Weekly actives', value: int(so.weeklyActives), sub: 'By activity' },
        { label: 'Follow someone', value: share(so.followingShare.share), sub: `${int(so.followingShare.following)} of ${int(so.followingShare.weeklyActives)} weekly actives` },
        { label: 'Follows', value: int(so.last7Days.follows.count), sub: `${dec(so.last7Days.follows.perWeeklyActive, 2)} per weekly active` },
        { label: 'Likes', value: int(so.last7Days.likes.count), sub: `${dec(so.last7Days.likes.perWeeklyActive, 2)} per weekly active` },
        { label: 'Comments', value: int(so.last7Days.comments.count), sub: `${dec(so.last7Days.comments.perWeeklyActive, 2)} per weekly active` },
        { label: 'Public profiles', value: share(so.publicProfiles.share), sub: `${int(so.publicProfiles.public)} of ${int(so.publicProfiles.users)} users` },
      ])),
    card('Platform',
      grid(2,
        el('div', { class: 'stack' },
          breakdown('Users by platform', [
            ['iOS', pf.byPlatform.ios], ['Android', pf.byPlatform.android], ['Web', pf.byPlatform.web], ['Unknown', pf.byPlatform.unknown],
          ], pf.users),
          !events && !byBuilds(m) && note('Until the app sends events, the platform comes from push tokens, so only people who turned on notifications have one.')),
        el('div', { class: 'stack' },
          subTitle(`App versions, last ${pf.appVersions.windowDays} days`),
          events
            ? [
              dataTable({
                id: 'app-versions',
                rows: pf.appVersions.byVersion,
                emptyText: 'No app versions in the last 30 days.',
                columns: [
                  { key: 'version', label: 'Version' },
                  { key: 'users', label: 'People', num: true, bar: true, fmt: int },
                ],
              }),
              note(`${plural(pf.appVersions.users, 'person', 'people')} used the app in the window.`),
            ]
            : noEvents(m)))),
  ];
}

// ── Events ──────────────────────────────────────────────────────────────────
//
// The app's raw events (ADMIN_DASHBOARD.md section 6.2). Live asks every 5 s,
// while this view is open and the tab is visible, for the ids above the highest
// one shown less 100: an id is taken when an insert runs, not when it commits,
// so a row can land behind rows already shown. Rows merge by id (the same id is
// the same row) into a list kept newest id first. Time window pages back by
// occurred_at and sends the server's cursor back exactly as it came.

const EVENTS_POLL_MS = 5000;
const EVENTS_OVERLAP = 100;
const EVENTS_KEEP = 500;
const EVENTS_MAX_NAMES = 30;
const EVENTS_MAX_DAYS = 90;
const DAY_MS = 86400000;
const PRESETS = [
  ['15m', 'Last 15 minutes', 15 * 60000],
  ['1h', 'Last hour', 3600000],
  ['24h', 'Last 24 hours', DAY_MS],
  ['7d', 'Last 7 days', 7 * DAY_MS],
];
const PLATFORMS = { ios: 'iOS', android: 'Android', web: 'Web' };

let eventsRun = 0; // bumped by every restart and when the view closes: an older answer is dropped
let feed = null; // the rows on screen and where their paging stands
let evUi = null; // the Events view's nodes while it is open
let pollTimer = null;
let tickTimer = null;
const pickers = { names: [], people: [], namesKey: '', peopleKey: '', known: new Map() }; // from the last answer

/** The Events view's choices when nothing is picked yet. */
function eventsChoices() {
  return { mode: 'live', names: [], userId: '', preset: '24h', from: '', to: '', paused: false };
}

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

/** An instant's New York wall clock: { year, month, day, hour, minute, second } as digits, and timeZoneName (EST or EDT). */
function nyClock(t) {
  const out = {};
  for (const { type, value } of nyParts.formatToParts(new Date(t))) out[type] = value;
  return out;
}

/** A server timestamp as epoch ms. Postgres writes up to 6 fractional digits;
 *  they are cut to 3 first, the form every browser's Date parses. */
function eventMs(s) {
  return typeof s === 'string' ? Date.parse(s.replace(/\.(\d+)/, (_, d) => `.${d.slice(0, 3).padEnd(3, '0')}`)) : NaN;
}

/** HH:MM:SS in New York, with the date when that is not today. */
function eventClock(t) {
  const p = nyClock(t);
  const now = nyClock(Date.now());
  const time = `${p.hour}:${p.minute}:${p.second}`;
  if (p.year === now.year && p.month === now.month && p.day === now.day) return time;
  const date = `${MONTHS[Number(p.month) - 1]} ${Number(p.day)}`;
  return p.year === now.year ? `${date}, ${time}` : `${date}, ${p.year}, ${time}`;
}

/** The date and time in New York to the millisecond: "Nov 2, 2026, 21:14:09.482 EST". */
function eventInstant(t) {
  const p = nyClock(t);
  const ms = String(new Date(t).getUTCMilliseconds()).padStart(3, '0');
  return `${MONTHS[Number(p.month) - 1]} ${Number(p.day)}, ${p.year}, ${p.hour}:${p.minute}:${p.second}.${ms} ${p.timeZoneName}`;
}

/** An instant as a datetime-local value in New York time: "2026-11-03T14:30". */
function nyInput(t) {
  const p = nyClock(t);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** A datetime-local value read as New York time, as epoch ms (NaN when it is not one). */
function fromNyInput(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return NaN;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  const offset = (t) => {
    const p = nyClock(t);
    const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return asUtc - Math.floor(t / 1000) * 1000;
  };
  return wall - offset(wall - offset(wall)); // the second pass settles the hours around a clock change
}

/** "just now", "3 s ago", "2 min ago", "1 hour ago". */
function sinceText(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 1) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
}

/** How late an event arrived: "3 min", "2 hours", "3 days". */
function lateText(seconds) {
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 48 * 3600) {
    const h = Math.floor(seconds / 3600);
    return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  }
  return `${Math.floor(seconds / 86400)} days`;
}

function personName(p) {
  return typeof p?.display_name === 'string' && p.display_name.trim() ? p.display_name : 'No name';
}

/** props as stored: an object's keys, or any other value whole, under "props". */
function propEntries(props) {
  if (props === null || props === undefined) return [];
  if (typeof props === 'object' && !Array.isArray(props)) return Object.entries(props);
  return [['props', props]];
}

/** A prop value as text: a string as it is, anything else as JSON. */
function propText(v) {
  return typeof v === 'string' ? v : JSON.stringify(v) ?? NA;
}

const isEventRow = (r) => r !== null && typeof r === 'object' && Number.isSafeInteger(r.id);

function viewEvents() {
  const f = state.events;
  const ui = {};
  f.paused = false; // the mode and filters stay when the view opens again; a pause does not

  const mode = seg('Events to show', [['live', 'Live'], ['window', 'Time window']], f.mode, (m) => {
    if (m === f.mode) return;
    f.mode = m;
    ui.live.hidden = m !== 'live';
    ui.window.hidden = m !== 'window';
    restartEvents();
  });
  ui.pause = el('button', { class: 'btn', type: 'button', onclick: togglePause }, f.paused ? 'Resume' : 'Pause');
  ui.updated = el('span', { class: 'updated' });
  ui.live = el('div', { class: 'events-live', hidden: f.mode !== 'live' }, ui.pause, ui.updated);

  ui.presets = seg('Time window', PRESETS.map(([key, label]) => [key, label]), f.preset, (key) => {
    f.preset = key;
    ui.formMsg.textContent = '';
    restartEvents();
  });
  ui.presets.classList.add('seg-wrap');
  ui.from = el('input', { class: 'input', id: 'events-from', type: 'datetime-local', value: f.from });
  ui.to = el('input', { class: 'input', id: 'events-to', type: 'datetime-local', value: f.to });
  ui.formMsg = el('p', { class: 'form-msg is-error', role: 'alert' });
  const form = el('form', { class: 'events-form', novalidate: true },
    el('div', { class: 'field' }, el('label', { for: 'events-from' }, 'From'), ui.from),
    el('div', { class: 'field' }, el('label', { for: 'events-to' }, 'To'), ui.to),
    el('button', { class: 'btn btn-primary', type: 'submit' }, 'Show'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    pickWindow();
  });
  ui.window = el('div', { class: 'events-window', hidden: f.mode !== 'window' },
    ui.presets, form, el('p', { class: 'hint' }, `New York time. At most ${EVENTS_MAX_DAYS} days.`), ui.formMsg);

  ui.namesText = el('span', { class: 'picker-text' });
  ui.namesButton = el('button', {
    class: 'input picker-btn', id: 'events-names-button', type: 'button',
    'aria-expanded': 'false', 'aria-controls': 'events-names', 'aria-labelledby': 'events-names-label events-names-button',
  }, ui.namesText, el('span', { class: 'picker-mark', 'aria-hidden': 'true' }, '▾'));
  ui.namesButton.addEventListener('click', () => {
    const open = ui.namesPanel.hidden;
    ui.namesPanel.hidden = !open;
    ui.namesButton.setAttribute('aria-expanded', String(open));
  });
  ui.namesList = el('div', { class: 'picker-list' });
  ui.namesNone = empty('No event names in the last 30 days.');
  ui.namesFull = el('span', { class: 'hint' }, `At most ${EVENTS_MAX_NAMES} at a time.`);
  ui.namesClear = el('button', {
    class: 'link-btn', type: 'button',
    onclick: () => {
      f.names = [];
      updateNamePicker();
      restartEvents();
      ui.namesList.querySelector('input')?.focus();
    },
  }, 'Clear');
  ui.namesPanel = el('div', { class: 'picker-panel', id: 'events-names', hidden: true },
    ui.namesNone, ui.namesList, el('div', { class: 'picker-foot' }, ui.namesFull, ui.namesClear));
  ui.person = el('select', { class: 'input', id: 'events-person' });
  ui.person.addEventListener('change', () => {
    f.userId = ui.person.value;
    restartEvents();
  });
  const filters = el('div', { class: 'events-filters' },
    el('div', { class: 'field' }, el('span', { id: 'events-names-label' }, 'Event names'), ui.namesButton),
    el('div', { class: 'field' }, el('label', { for: 'events-person' }, 'Person'), ui.person));

  ui.status = el('div', { class: 'events-status' });
  ui.list = el('ol', { class: 'events', 'aria-label': 'Events' });
  ui.olderMsg = el('div', { class: 'events-status' });
  ui.more = el('button', { class: 'btn', type: 'button', onclick: () => loadWindow(true) }, 'Load older');
  ui.foot = el('div', { class: 'events-foot', hidden: true }, ui.olderMsg, ui.more);

  evUi = ui;
  drawNamePicker();
  drawPersonPicker();
  return [
    intro('Phones send events in batches, so a new event can take about 15 seconds to show.'),
    el('div', { class: 'view-tools' }, mode, ui.live),
    ui.window,
    filters,
    ui.namesPanel,
    ui.status,
    ui.list,
    ui.foot,
  ];
}

/** The filters every events call carries. No names key when none is picked: [] is a 400. */
function eventsFilters() {
  const f = state.events;
  const out = {};
  if (f.names.length > 0) out.names = [...f.names];
  if (f.userId) out.user_id = f.userId;
  out.include_test = state.includeTest;
  out.builds = buildsParam();
  return out;
}

function startEvents() {
  tickTimer = setInterval(tick, 1000);
  restartEvents();
}

/** Closes the feed: no more polls, and an answer still on its way is dropped. */
function stopEvents() {
  eventsRun += 1;
  clearTimeout(pollTimer);
  clearInterval(tickTimer);
  pollTimer = null;
  tickTimer = null;
  evUi = null;
  feed = null;
}

/** A new mode or filter: the list starts again from nothing. */
function restartEvents() {
  if (!evUi) return;
  eventsRun += 1;
  clearTimeout(pollTimer);
  pollTimer = null;
  feed = {
    ids: [], byId: new Map(), loaded: false, busy: false, error: null, errorOlder: false,
    updatedAt: null, next: null, from: null, to: null, dropped: false, statusKey: null, byBuilds: false,
  };
  clear(evUi.list);
  drawStatus();
  tick();
  if (state.events.mode === 'live') poll(true);
  else loadWindow(false);
}

function livePolling() {
  return evUi !== null && state.events.mode === 'live' && !state.events.paused && !document.hidden;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = livePolling() ? setTimeout(poll, EVENTS_POLL_MS) : null;
}

/** One live call. `force` answers a person's own click even while paused. */
async function poll(force = false) {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (!evUi || state.events.mode !== 'live' || (!force && !livePolling())) return;
  const run = eventsRun;
  const target = feed;
  const body = { action: 'events', mode: 'live' };
  // the overlap brings back a row that committed after rows with higher ids were shown
  if (target.ids.length > 0) body.after_id = Math.max(0, target.ids[0] - EVENTS_OVERLAP);
  Object.assign(body, eventsFilters());
  try {
    const answer = await call(body);
    if (run !== eventsRun) return;
    syncPickers(answer);
    syncBuilds(answer, body.include_test === true);
    target.byBuilds = Array.isArray(answer.builds) && state.builds !== 'all'; // the server filtered by build
    mergeRows(Array.isArray(answer.rows) ? answer.rows : [], target.loaded);
    target.loaded = true;
    target.error = null;
    target.updatedAt = Date.now();
  } catch (e) {
    if (e instanceof SignedOut || run !== eventsRun) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    target.error = e;
  }
  drawStatus();
  tick();
  schedulePoll();
}

function togglePause() {
  const f = state.events;
  f.paused = !f.paused;
  evUi.pause.textContent = f.paused ? 'Resume' : 'Pause';
  if (f.paused) {
    clearTimeout(pollTimer);
    pollTimer = null;
  } else {
    poll(true);
  }
}

/** Live keeps the newest id first; a row that committed late takes its place by id. */
function mergeRows(rows, isNew) {
  const ids = feed.ids;
  for (const r of rows) {
    if (!isEventRow(r) || feed.byId.has(r.id)) continue;
    let lo = 0;
    let hi = ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ids[mid] > r.id) lo = mid + 1;
      else hi = mid;
    }
    const node = eventItem(r, isNew);
    evUi.list.insertBefore(node, lo < ids.length ? feed.byId.get(ids[lo]) : null);
    ids.splice(lo, 0, r.id);
    feed.byId.set(r.id, node);
  }
  while (ids.length > EVENTS_KEEP) {
    const id = ids.pop();
    feed.byId.get(id).remove();
    feed.byId.delete(id);
    feed.dropped = true;
  }
}

/** The form's From and To, as New York times. Checked here, so a bad window never reaches the server. */
function pickWindow() {
  const ui = evUi;
  const f = state.events;
  const from = fromNyInput(ui.from.value);
  const to = fromNyInput(ui.to.value);
  let error = '';
  if (!Number.isFinite(from) || !Number.isFinite(to)) error = 'Pick a From time and a To time.';
  else if (from >= to) error = 'The From time must be before the To time.';
  else if (to - from > EVENTS_MAX_DAYS * DAY_MS) error = `The window can be at most ${EVENTS_MAX_DAYS} days.`;
  ui.formMsg.textContent = error;
  if (error) return;
  f.preset = null;
  f.from = ui.from.value;
  f.to = ui.to.value;
  for (const button of ui.presets.children) button.setAttribute('aria-pressed', 'false');
  restartEvents();
}

/** A page of the window, newest first: the first, or the next one back with the server's cursor. */
async function loadWindow(older) {
  const f = state.events;
  const target = feed;
  if (!older) {
    let from;
    let to;
    if (f.preset) {
      to = Date.now();
      from = to - PRESETS.find(([key]) => key === f.preset)[2];
      evUi.from.value = nyInput(from);
      evUi.to.value = nyInput(to);
    } else {
      from = fromNyInput(f.from);
      to = fromNyInput(f.to);
    }
    target.from = new Date(from).toISOString();
    target.to = new Date(to).toISOString();
  }
  const run = eventsRun;
  const body = { action: 'events', mode: 'window', from: target.from, to: target.to };
  if (older) body.before = target.next; // exactly as it came: never reformatted
  Object.assign(body, eventsFilters());
  target.busy = true;
  target.error = null;
  drawStatus();
  try {
    const answer = await call(body);
    if (run !== eventsRun) return;
    syncPickers(answer);
    syncBuilds(answer, body.include_test === true);
    target.byBuilds = Array.isArray(answer.builds) && state.builds !== 'all';
    for (const r of Array.isArray(answer.rows) ? answer.rows : []) {
      if (!isEventRow(r) || target.byId.has(r.id)) continue;
      const node = eventItem(r, false);
      evUi.list.append(node);
      target.ids.push(r.id);
      target.byId.set(r.id, node);
    }
    target.next = answer.next ?? null;
    target.loaded = true;
  } catch (e) {
    if (e instanceof SignedOut || run !== eventsRun) return;
    if (e.status === 403) {
      renderNotAdmin();
      return;
    }
    target.error = e;
    target.errorOlder = older;
  }
  target.busy = false;
  drawStatus();
}

/** Loading, the empty and error states above the list, and Load older below it.
 *  Redrawn only when they change, so an alert is not read out again on every poll. */
function drawStatus() {
  const ui = evUi;
  if (!ui || !feed) return;
  const f = state.events;
  const live = f.mode === 'live';
  const filtered = f.names.length > 0 || f.userId !== '';
  const top = [];
  if (feed.error && !feed.errorOlder) {
    top.push(['error', feed.loaded && live
      ? `The last update failed (${errorText(feed.error)}).`
      : `The events did not load (${errorText(feed.error)}).`]);
  } else if (!feed.loaded) {
    top.push(['loading']);
  }
  if (feed.loaded && feed.ids.length === 0) {
    // under a build choice the way back to every build comes with it; the filters' words stay when they are set
    top.push([feed.byBuilds ? 'builds' : 'empty', live
      ? (filtered ? 'No events match these filters yet.' : feed.byBuilds ? NO_BUILD_EVENTS : 'No events yet.')
      : (filtered ? 'No events match these filters in this window.' : feed.byBuilds ? 'No events from these builds in this window.' : 'No events in this window.')]);
  }
  if (live && feed.dropped) top.push(['note', `Only the newest ${int(EVENTS_KEEP)} are kept on screen.`]);
  const older = !live && feed.error && feed.errorOlder ? `The older events did not load (${errorText(feed.error)}).` : '';
  const key = JSON.stringify([top, older]);
  if (key !== feed.statusKey) {
    feed.statusKey = key;
    clear(ui.status);
    add(ui.status, top.map(([kind, text]) => {
      if (kind === 'error') return problem(text, live ? () => poll(true) : restartEvents);
      if (kind === 'loading') return loading();
      if (kind === 'builds') return el('div', { class: 'empty' }, buildsEmptyLine(text));
      return kind === 'empty' ? empty(text) : note(text);
    }));
    clear(ui.olderMsg);
    if (older) ui.olderMsg.append(problem(older, null));
  }
  ui.foot.hidden = live || (feed.next === null && !older);
  ui.more.hidden = feed.next === null;
  ui.more.disabled = feed.busy;
  ui.more.textContent = feed.busy && feed.loaded ? 'Loading' : 'Load older';
}

/** "Updated 3 s ago", once a second while the view is open. */
function tick() {
  if (!evUi || !feed) return;
  evUi.updated.textContent = feed.updatedAt === null ? '' : `Updated ${sinceText(Date.now() - feed.updatedAt)}`;
}

/** names and people come with every answer; the pickers are redrawn only when they change. */
function syncPickers(answer) {
  const names = Array.isArray(answer.names) ? answer.names.filter((n) => typeof n === 'string') : [];
  const people = Array.isArray(answer.people) ? answer.people.filter((p) => typeof p?.id === 'string') : [];
  for (const p of people) pickers.known.set(p.id, p);
  const namesKey = JSON.stringify(names);
  if (namesKey !== pickers.namesKey) {
    pickers.namesKey = namesKey;
    pickers.names = names;
    drawNamePicker();
  }
  const peopleKey = JSON.stringify(people);
  if (peopleKey !== pickers.peopleKey) {
    pickers.peopleKey = peopleKey;
    pickers.people = people;
    drawPersonPicker();
  }
}

/** The event names as checkboxes. A name picked earlier stays listed after it drops out of the 30 days. */
function drawNamePicker() {
  const ui = evUi;
  if (!ui) return;
  const f = state.events;
  const focused = ui.namesList.contains(document.activeElement) ? document.activeElement.value : null;
  clear(ui.namesList);
  for (const name of [...new Set([...pickers.names, ...f.names])].sort()) {
    const box = el('input', { type: 'checkbox', value: name });
    box.addEventListener('change', () => {
      f.names = box.checked ? [...f.names, name].sort() : f.names.filter((n) => n !== name);
      updateNamePicker();
      restartEvents();
    });
    ui.namesList.append(el('label', { class: 'pick' }, box, el('span', {}, name)));
    if (name === focused) box.focus();
  }
  ui.namesNone.hidden = ui.namesList.childElementCount > 0;
  updateNamePicker();
}

function updateNamePicker() {
  const ui = evUi;
  const picked = new Set(state.events.names);
  const full = picked.size >= EVENTS_MAX_NAMES;
  for (const box of ui.namesList.querySelectorAll('input')) {
    box.checked = picked.has(box.value);
    box.disabled = full && !box.checked;
  }
  ui.namesFull.hidden = !full;
  ui.namesClear.hidden = picked.size === 0;
  ui.namesText.textContent = picked.size === 0 ? 'All events' : [...picked].join(', ');
}

/** Everyone, then the people of the last 30 days. A person picked earlier stays listed. */
function drawPersonPicker() {
  const ui = evUi;
  if (!ui) return;
  const f = state.events;
  const people = [...pickers.people];
  if (f.userId && !people.some((p) => p.id === f.userId)) {
    people.push(pickers.known.get(f.userId) ?? { id: f.userId, display_name: null, test: false });
  }
  const label = (p) => `${personName(p)}${p.test === true ? ' (test)' : ''}`;
  const uses = new Map();
  for (const p of people) uses.set(label(p), (uses.get(label(p)) ?? 0) + 1);
  clear(ui.person);
  add(ui.person, [
    el('option', { value: '' }, 'Everyone'),
    // two people with one name are told apart by the start of their id
    people.map((p) => el('option', { value: p.id }, uses.get(label(p)) > 1 ? `${label(p)}, ${p.id.slice(0, 8)}` : label(p))),
  ]);
  ui.person.value = f.userId;
}

function eventItem(r, isNew) {
  const at = eventMs(r.occurred_at);
  const lateBy = (eventMs(r.received_at) - at) / 1000;
  const props = propEntries(r.props);
  const device = [PLATFORMS[r.platform] ?? r.platform, r.app_version].filter((s) => typeof s === 'string' && s !== '').join(' ');
  const dev = r.channel === 'dev';
  const prop = ([k, v]) => el('span', { class: 'ev-prop' }, el('span', { class: 'ev-key' }, `${k}:`), ' ', propText(v));
  const row = el('button', { class: 'ev-row', type: 'button', 'aria-expanded': 'false' },
    el('span', { class: 'ev-time' }, Number.isFinite(at) ? el('time', { datetime: new Date(at).toISOString() }, eventClock(at)) : NA),
    el('span', { class: 'ev-name' }, r.name),
    el('span', { class: 'ev-meta' },
      el('span', { class: 'ev-who' },
        el('span', { class: 'ev-person' }, personName(r.user)),
        r.user?.test === true && el('span', { class: 'chip' }, 'test')),
      r.screen && el('span', { class: 'ev-screen' }, r.screen),
      (device || dev) && el('span', { class: 'ev-device' },
        device && el('span', { class: 'ev-platform' }, device),
        dev && el('span', { class: 'chip' }, 'dev'))),
    props.length > 0 && el('span', { class: 'ev-props' },
      props.slice(0, 3).map(prop),
      props.length > 3 && el('span', { class: 'ev-prop ev-key' }, `+${props.length - 3} more`)),
    lateBy > 60 && el('span', { class: 'ev-late' }, `arrived ${lateText(lateBy)} late`));
  const more = el('div', { class: 'ev-more', hidden: true });
  row.addEventListener('click', () => {
    const open = more.hidden;
    if (open && !more.firstChild) add(more, eventDetail(r));
    more.hidden = !open;
    row.setAttribute('aria-expanded', String(open));
  });
  return el('li', { class: cls('event', isNew && 'is-new'), 'data-id': r.id }, row, more);
}

/** The opened row: every field the events action returns (ADMIN_DASHBOARD.md 6.2), labelled,
 *  then every prop, then Copy JSON with the row exactly as it came. */
function eventDetail(r) {
  const pair = (label, ...value) => [el('dt', {}, label), el('dd', {}, value)];
  const text = (v) => (v === null || v === undefined || v === '' ? NA : String(v));
  const time = (raw) => {
    const t = eventMs(raw);
    return [Number.isFinite(t) ? eventInstant(t) : NA, el('span', { class: 'ev-raw' }, text(raw))];
  };
  const props = propEntries(r.props);
  const copy = el('button', { class: 'btn', type: 'button' }, 'Copy JSON');
  let reset = null;
  copy.addEventListener('click', async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(JSON.stringify(r, null, 2));
      copied = true;
    } catch {
      // no clipboard in this page, or the browser refused it
    }
    copy.textContent = copied ? 'Copied' : 'Could not copy';
    clearTimeout(reset);
    reset = setTimeout(() => {
      copy.textContent = 'Copy JSON';
    }, 2000);
  });
  return [
    el('dl', { class: 'ev-fields' },
      pair('Event id', text(r.id)),
      pair('Event', text(r.name)),
      pair('Occurred', time(r.occurred_at)),
      pair('Received', time(r.received_at)),
      pair('Person', personName(r.user)),
      pair('User id', text(r.user?.id)),
      pair('Test account', r.user?.test === true ? 'Yes' : 'No'),
      pair('Screen', text(r.screen)),
      pair('Platform', text(r.platform)),
      pair('App version', text(r.app_version)),
      pair('Build', text(r.build)),
      pair('OS', text(r.os_version)),
      pair('Session', text(r.session_id)),
      pair('Order in session', text(r.seq)),
      pair('Schema version', text(r.schema_version)),
      pair('Build channel', text(r.channel)),
      pair('Commit', text(r.commit)),
      pair('Phone model', text(r.device_model)),
      pair('Language', text(r.locale)),
      pair('Time zone', text(r.timezone)),
      pair('Online', r.is_online === true ? 'Yes' : r.is_online === false ? 'No' : NA)),
    el('div', { class: 'ev-section' },
      el('p', { class: 'ev-head' }, 'Props'),
      props.length > 0
        ? el('dl', { class: 'ev-fields' }, props.map(([k, v]) => pair(k, propText(v))))
        : el('p', { class: 'muted' }, 'None')),
    el('div', {}, copy),
  ];
}

// ── Retention ───────────────────────────────────────────────────────────────

function viewRetention(m) {
  const r = m.admin.retention;
  const churn = m.admin.churn;
  const events = hasEvents(m);
  const today = m.admin.scope.today;
  return [
    intro(`Each row is the people who signed up in one week. Each cell is the share of them active in a later week, where week 0 is the sign-up week. A week that has not finished yet shows n/a.${scopeNote(m)}`),
    card('By activity', retentionTable('retention-activity', r.byActivity, r.weekCount)),
    card('By events', events
      ? [retentionTable('retention-events', r.byEvents, r.weekCount), note('Weeks before the first full week of events also show n/a.')]
      : noEvents(m)),
    card('Accounts deleted', churn.total === 0
      ? empty('No accounts deleted yet.')
      : [
        tiles([
          { label: 'Deleted', value: int(churn.total) },
          { label: 'iOS', value: int(churn.byPlatform.ios) },
          { label: 'Android', value: int(churn.byPlatform.android) },
          { label: 'Platform unknown', value: int(churn.byPlatform.unknown) },
        ]),
        grid(2,
          chartCard({
            id: 'churn-deleted', title: 'Deleted per week', x: 'week', type: 'bar',
            points: fillWeeks(churn.byDeletedWeek, 'deleted', mondayOf(today)),
            series: [{ label: 'Deleted', value: (p) => p.deleted }],
          }),
          chartCard({
            id: 'churn-joined', title: 'Deleted, by the week they joined', x: 'week', type: 'bar',
            points: fillWeeks(churn.byJoinedWeek, 'deleted', null),
            series: [{ label: 'Deleted', value: (p) => p.deleted }],
          })),
      ],
      note('From the anonymous record kept when someone deletes their account: a sign-up week, a deletion week and a platform. Test accounts are never in it.')),
  ];
}

// ── Restaurants ─────────────────────────────────────────────────────────────

function priceText(p) {
  return p && p.count > 0 ? `${money(p.median)} (${plural(p.count, 'glug', 'glugs')})` : NA;
}

function viewRestaurants(m) {
  const r = m.admin.restaurants;
  const lfs = r.logsFromScan;
  return [
    intro(`A venue is a Google place on a wine list scan or a glug. All figures are all time.${scopeNote(m)}`),
    card('Reach', tiles([
      { label: 'Wine list scans with a venue', value: share(r.menuScans.share), sub: `${int(r.menuScans.withVenue)} of ${int(r.menuScans.total)}` },
      { label: 'Venues', value: int(r.uniqueVenues.total), sub: `${int(r.uniqueVenues.fromScans)} from scans, ${int(r.uniqueVenues.fromLogs)} from glugs` },
      { label: 'Venues scanned more than once', value: int(r.venuesScannedMoreThanOnce) },
      { label: 'Venues scanned by two or more people', value: int(r.venuesScannedByMoreThanOneUser) },
      { label: 'Glugs with a venue', value: share(r.logs.share), sub: `${int(r.logs.withVenue)} of ${int(r.logs.total)}` },
    ])),
    card('Median price paid',
      staticTable(['', 'Bottle', 'Glass'], [
        ['At a venue', priceText(r.paidPrice.atRestaurants.bottle), priceText(r.paidPrice.atRestaurants.glass)],
        ['All glugs', priceText(r.paidPrice.allLogs.bottle), priceText(r.paidPrice.allLogs.glass)],
      ])),
    card('Top venues',
      dataTable({
        id: 'venues',
        rows: r.topVenues,
        search: (v) => `${v.name} ${v.neighbourhood ?? ''}`,
        searchLabel: 'Search venues',
        emptyText: 'No venues yet.',
        columns: [
          { key: 'name', label: 'Venue', wrap: true },
          { key: 'neighbourhood', label: 'Neighborhood', wrap: true },
          { key: 'scans', label: 'Scans', num: true, fmt: int },
          { key: 'users', label: 'People', num: true, fmt: int },
          { key: 'logs', label: 'Glugs', num: true, fmt: int },
        ],
      }),
      note('The top 20 by wine list scans, then by glugs.')),
    card('Glugs from a scan', lfs
      ? tiles([
        { label: 'Glugs saved', value: int(lfs.loggedEvents) },
        { label: 'From a scan', value: share(lfs.shareFromScan), sub: plural(lfs.fromScan, 'glug', 'glugs') },
        { label: 'The top pick', value: share(lfs.shareTopPickOfScanLogs), sub: `${int(lfs.topPick)} of the glugs from a scan` },
      ])
      : noEvents(m)),
  ];
}

// ── Scans ───────────────────────────────────────────────────────────────────

function countColumns(labelKey, label) {
  return [
    { key: labelKey, label },
    { key: 'count', label: 'Rows', num: true, bar: true, fmt: int },
    { key: 'pct', label: 'Share', num: true, fmt: pct },
  ];
}

function viewScans(m) {
  const q = m.sheet.scanQuality;
  const p = m.sheet.performance;
  return [
    intro(`Wine list rows from the last ${q.windowDays} days, from the sheet.${scopeNote(m)}`),
    card('Quality',
      tiles([
        { label: 'Wine list rows', value: int(q.totalRows) },
        { label: 'Resolved', value: pct(q.resolvedPct), sub: 'A catalog match or a borrowed estimate' },
        { label: 'No match', value: pct(q.noMatchPct) },
      ]),
      grid(2,
        chartCard({
          id: 'scans-resolved', title: 'Resolved per day', x: 'day', points: q.resolvedPctByDay, fmt: pct, percent: true,
          series: [{ label: 'Resolved', value: (d) => d.resolvedPct }],
          extra: (d) => [`Rows: ${int(d.rows)}`],
        }),
        chartCard({
          id: 'scans-rows', title: 'Wine list rows per day', x: 'day', type: 'bar', points: q.resolvedPctByDay,
          series: [{ label: 'Rows', value: (d) => d.rows }],
        }))),
    card('Outcomes', dataTable({ id: 'scans-outcomes', rows: q.byOutcome, columns: countColumns('label', 'Outcome') })),
    card('By color', dataTable({
      id: 'scans-colour',
      rows: q.byColour,
      columns: [
        { key: 'colour', label: 'Color' },
        { key: 'catalog', label: 'Catalog', num: true, fmt: int },
        { key: 'borrowed', label: 'Borrowed', num: true, fmt: int },
        { key: 'thin', label: 'Not borrowed', num: true, fmt: int },
        { key: 'incomplete', label: 'Incomplete', num: true, fmt: int },
        { key: 'noMatch', label: 'No match', num: true, fmt: int },
        { key: 'nonWine', label: 'Not wine', num: true, fmt: int },
        { key: 'other', label: 'Other', num: true, fmt: int },
        { key: 'total', label: 'Total', num: true, fmt: int },
      ],
    })),
    grid(2,
      card('Match tier', dataTable({ id: 'scans-tier', rows: q.byTier, columns: countColumns('tier', 'Tier') })),
      card('Borrow status', dataTable({ id: 'scans-borrow', rows: q.borrowStatus, columns: countColumns('status', 'Status') })),
      card('Borrow distance', dataTable({
        id: 'scans-distance',
        rows: q.borrowDistanceHisto,
        columns: [{ key: 'bucket', label: 'Distance' }, { key: 'count', label: 'Rows', num: true, bar: true, fmt: int }],
      })),
      card('Bucket size of resolved estimates', dataTable({
        id: 'scans-bucket',
        rows: q.bucketNHisto,
        columns: [{ key: 'band', label: 'Wines in the bucket' }, { key: 'count', label: 'Rows', num: true, bar: true, fmt: int }],
      }))),
    card('Recent scans', dataTable({
      id: 'scans-recent',
      rows: q.recentScans,
      columns: [
        { key: 'scanId8', label: 'Scan' },
        { key: 'date', label: 'Date', fmt: day },
        { key: 'displayName', label: 'Person', wrap: true },
        { key: 'rows', label: 'Rows', num: true, fmt: int },
        { key: 'resolvedPct', label: 'Resolved', num: true, fmt: pct },
      ],
    })),
    card('Performance',
      tiles([
        { label: 'Rows per scan, median', value: int(p.rowsPerScan.median), sub: `Least ${int(p.rowsPerScan.min)}, 95th percentile ${int(p.rowsPerScan.p95)}, most ${int(p.rowsPerScan.max)}` },
        { label: 'Pages per scan', value: dec(p.avgPagesPerScan, 2), sub: 'Average, last 30 days' },
        { label: 'Bottle scan time', value: ms(p.bottleLatency), sub: p.bottleLatencyNote },
      ]),
      grid(2,
        chartCard({
          id: 'perf-wall', title: 'Wine list scan time per day', x: 'day', points: p.menuByDay, fmt: ms,
          series: [{ label: 'Median', value: (d) => d.p50WallMs }, { label: '95th percentile', value: (d) => d.p95WallMs }],
          extra: (d) => [`Scans: ${int(d.scans)}`],
        }),
        chartCard({
          id: 'perf-index', title: 'Catalog lookup time per day', x: 'day', points: p.menuByDay, fmt: ms,
          series: [{ label: 'Median', value: (d) => d.p50CatalogIdxMs }, { label: '95th percentile', value: (d) => d.p95CatalogIdxMs }],
        }))),
  ];
}

// ── Catalog ─────────────────────────────────────────────────────────────────

function viewCatalog(m) {
  const h = m.sheet.catalogHealth;
  const c = h.counts;
  const gaps = m.sheet.catalogGaps;
  const yesNo = (v) => (v ? 'Yes' : 'No');
  return [
    intro('The catalog counts approved curator wines only. A gap is a group of wine list rows from the last 30 days that matched nothing, by grape, region, color and type.'),
    card('Catalog', tiles([
      { label: 'Catalog wines', value: int(c.curatorWines), sub: 'Approved curator wines' },
      { label: 'Scanner mints', value: int(c.scannerMints) },
      { label: 'Mints pending review', value: int(c.mintsPendingReview), sub: c.oldestPendingMint ? `Oldest from ${dayYear(c.oldestPendingMint)}` : 'None waiting' },
      { label: 'Mints kept for their user only', value: int(c.reviewUserOnly) },
      { label: 'Vintage unknown', value: int(c.vintageUnknown) },
      { label: 'No editorial', value: int(c.noEditorial) },
      { label: 'No current taste profile', value: int(c.noCurrentTaste) },
      { label: 'Grapes', value: int(c.distinctGrapes) },
      { label: 'Regions', value: int(c.distinctRegions) },
      { label: 'Buckets', value: int(c.bucketCount) },
    ])),
    grid(2,
      card('Bucket sizes', dataTable({
        id: 'catalog-bands',
        rows: h.bucketBands,
        columns: [{ key: 'band', label: 'Wines in the bucket' }, { key: 'count', label: 'Buckets', num: true, bar: true, fmt: int }],
      })),
      card('Aliases and hygiene', kv([
        ['Grape aliases', int(h.aliases.grape)],
        ['Region aliases', int(h.aliases.region)],
        ['Rows matched only through an alias, last 30 days', int(h.aliases.rowsMatchedOnlyViaAlias30d)],
        ['LWIN codes on more than one label', `${int(h.hygiene.lwinCrossLabelCodes)} codes, ${int(h.hygiene.lwinCrossLabelWines)} wines`],
        ['Names with a bottle size in them', int(h.hygiene.bottleSizeNames)],
        ['One taste vector over 3 or more vintages', `${int(h.hygiene.repeatedVectorGroups)} groups, ${int(h.hygiene.repeatedVectorWines)} wines`],
        ['Producers spelled more than one way', `${int(h.hygiene.producerSpellingClusters)} producers, ${int(h.hygiene.producerSpellingWines)} wines`],
      ]))),
    card('Catalog gaps', dataTable({
      id: 'catalog-gaps',
      rows: gaps.groups,
      search: (g) => [g.grape, g.region, g.colour, g.type, g.example, g.verdict].join(' '),
      searchLabel: 'Search gaps',
      emptyText: 'No gaps in the last 30 days.',
      columns: [
        { key: 'grape', label: 'Grape', wrap: true },
        { key: 'region', label: 'Region', wrap: true },
        { key: 'colour', label: 'Color' },
        { key: 'type', label: 'Type' },
        { key: 'rows', label: 'Rows', num: true, fmt: int },
        { key: 'scans', label: 'Scans', num: true, fmt: int },
        { key: 'users', label: 'People', num: true, fmt: int },
        { key: 'example', label: 'Example', wrap: true },
        { key: 'verdict', label: 'In the catalog' },
      ],
    })),
    grid(2,
      card('Missing grapes', dataTable({
        id: 'gap-grapes',
        rows: gaps.topGrapes,
        columns: [
          { key: 'grape', label: 'Grape', wrap: true },
          { key: 'rows', label: 'Rows', num: true, bar: true, fmt: int },
          { key: 'scans', label: 'Scans', num: true, fmt: int },
          { key: 'inCatalog', label: 'In the catalog', fmt: yesNo, value: (r) => (r.inCatalog ? 1 : 0) },
        ],
      })),
      card('Missing regions', dataTable({
        id: 'gap-regions',
        rows: gaps.topRegions,
        columns: [
          { key: 'region', label: 'Region', wrap: true },
          { key: 'rows', label: 'Rows', num: true, bar: true, fmt: int },
          { key: 'scans', label: 'Scans', num: true, fmt: int },
          { key: 'inCatalog', label: 'In the catalog', fmt: yesNo, value: (r) => (r.inCatalog ? 1 : 0) },
        ],
      }))),
  ];
}

// ── Logging and taste ───────────────────────────────────────────────────────

function countTable(id, rows, key, label, valueKey = 'count', valueLabel = 'Glugs') {
  return dataTable({
    id,
    rows,
    columns: [
      { key, label, wrap: true },
      { key: valueKey, label: valueLabel, num: true, bar: true, fmt: int },
    ],
  });
}

function dimensionTable(dims) {
  if (!dims.length) return empty('No taste profiles yet.');
  const ranges = dims[0].buckets.map((b) => b.range);
  const max = Math.max(1, ...dims.flatMap((d) => d.buckets.map((b) => b.count)));
  return el('div', { class: 'table-wrap' }, el('table', { class: 'heat' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', class: 'cohort' }, 'Dimension'), ranges.map((r) => el('th', { scope: 'col', class: 'num' }, r)))),
    el('tbody', {}, dims.map((d) => el('tr', {},
      el('th', { scope: 'row', class: 'cohort' }, String(d.dimension).replace(/_/g, ' ')),
      d.buckets.map((b) => shadeCell(el('td', {}, int(b.count)), b.count / max)))))));
}

function viewLogging(m) {
  const t = m.sheet.loggingTaste;
  return [
    intro(`Every glug, from the sheet.${scopeNote(m)}`),
    grid(3,
      card('Ratings', countTable('logging-rating', t.byRating, 'rating', 'Rating')),
      card('Colors', countTable('logging-colour', t.byColour, 'colour', 'Color')),
      card('Occasions', countTable('logging-occasion', t.byOccasion, 'occasion', 'Occasion'))),
    card('Price paid', dataTable({
      id: 'logging-price',
      rows: t.priceByUnit,
      emptyText: 'No prices yet.',
      columns: [
        { key: 'unit', label: 'Per' },
        { key: 'count', label: 'Glugs', num: true, fmt: int },
        { key: 'min', label: 'Least', num: true, fmt: money },
        { key: 'p25', label: '25th percentile', num: true, fmt: money },
        { key: 'median', label: 'Median', num: true, fmt: money },
        { key: 'p75', label: '75th percentile', num: true, fmt: money },
        { key: 'max', label: 'Most', num: true, fmt: money },
      ],
    })),
    grid(2,
      card('Descriptors matched', countTable('logging-descriptors', t.topDescriptorsMatched, 'text', 'Descriptor')),
      card('Descriptor tags', countTable('logging-tags', t.topDescriptorTags, 'tag', 'Tag')),
      card('Food pairings', countTable('logging-pairings', t.topFoodPairings, 'pairing', 'Pairing')),
      card('Food pairings, typed', countTable('logging-pairing-text', t.foodPairingFreeText, 'text', 'What they typed'))),
    grid(2,
      card('Glugs per person',
        tiles([
          { label: 'People with glugs', value: int(t.logsPerUser.usersWithLogs) },
          { label: 'Median glugs each', value: dec(t.logsPerUser.medianPerLogger, 1) },
        ]),
        countTable('logging-per-user', t.logsPerUser.bands, 'band', 'Glugs', 'count', 'People')),
      card('Where glugs come from', kv([
        ['From a scan', int(t.logSource.fromScan)],
        ['From the catalog', int(t.logSource.fromCatalog)],
        ['Other', int(t.logSource.fromOther)],
        ['Share from a scan', pct(t.logSource.pctFromScan)],
      ]))),
    grid(2,
      card('Colors picked at onboarding', countTable('logging-coverage', t.tasteCoverage, 'colour', 'Color', 'usersPicked', 'People')),
      card('Taste dimensions',
        dimensionTable(t.dimensionDistributions),
        note('Every color of every current taste profile, on the 1 to 4 scale.'))),
  ];
}

// ── Testers ─────────────────────────────────────────────────────────────────

// metrics' people (ADMIN_DASHBOARD.md 6.5, admin-dashboard v7): one row per person with a
// profile, in the server's order (people seen in the app first, the most recent first). Each
// carries the sheet's Testers columns, the platform, version, build and channel of their newest
// app event whatever the Builds choice (the 1.0 builds send none), their taste sentence with
// its whole history (glug-app docs/architecture/TASTE_SENTENCE_HISTORY_PLAN.md), and, since v38,
// who told them about Glug: toldBy, the name of the person they named at sign-up (or null), and
// brought, how many people named them, both only among the people the answer lists. An answer
// without people (a server before v7) gets the sheet's 50 testers instead.

const NO_EVENTS_HINT = '1.0 or not opened since updating';

/** A history row's source as the opened row labels it; a source not listed here is shown as it comes. */
const SENTENCE_SOURCES = {
  first: 'First sentence',
  change: 'Changed · shared to Feed',
  change_no_card: 'Changed',
  baseline: 'Starting point',
  reconstructed: 'Reconstructed',
};

const RECONSTRUCTED_NOTE = "Rebuilt from their past ratings with today's rules, not necessarily what they saw.";

/** What Sentence changes counts: a live change, with a Feed card or without (not a first
 *  sentence, the starting point, a reconstructed row or a source this page does not know). */
const REAL_CHANGES = new Set(['change', 'change_no_card']);

/** An instant's New York date, "2026-11-04". */
function nyDate(t) {
  const p = nyClock(t);
  return `${p.year}-${p.month}-${p.day}`;
}

/** An instant as its New York day: "Today", "Yesterday", else "Nov 4" (with the year when it is not this one). */
function dayWord(v) {
  const t = eventMs(v);
  if (!Number.isFinite(t)) return NA;
  const today = nyDate(Date.now());
  const d = nyDate(t);
  if (d === today) return 'Today';
  if (d === addDays(today, -1)) return 'Yesterday';
  return seenDay(v);
}

/** "1.0.1 (34)": the version and the build number, or null when the event carried neither. */
function versionText(p) {
  const build = buildText(p.build);
  return [buildText(p.appVersion), build && `(${build})`].filter(Boolean).join(' ') || null;
}

const textOf = (v) => (typeof v === 'string' && v.trim() ? v : null);
const nameOf = (r) => textOf(r.displayName);
const historyOf = (p) => (Array.isArray(p.sentenceHistory) ? p.sentenceHistory.filter((s) => s !== null && typeof s === 'object') : []);

function viewTesters(m) {
  if (!Array.isArray(m.people)) {
    const rows = m.sheet.testers;
    return [
      intro(`The ${int(rows.length)} people active most recently, from the sheet. Last active is the last day they did something in Glug: a glug, a scan, a like, a comment, a follow, a want to try or a collection add.${scopeNote(m)}`),
      card(null, testersTable(rows, false), note('This answer has no app versions or taste sentences.')),
    ];
  }
  // the server leaves the test accounts out unless they are counted; this keeps to the answer's own scope
  const rows = m.people.filter((p) => p !== null && typeof p === 'object' && (m.admin.scope.includeTest === true || p.isTest !== true));
  return [
    intro(`Everyone with a profile, ${plural(rows.length, 'person', 'people')}, the most recently seen first. Last active is the last day they did something in Glug: a glug, a scan, a like, a comment, a follow, a want to try or a collection add. Tap a row for the history of that person's taste sentence. The opened row also has Delete account.${scopeNote(m)}`),
    card(null, testersTable(rows, true),
      note("Platform, Version and Last seen in app come from each person's newest app event, whatever the Builds choice. Sentence changes counts the changes made since recording began, with a Feed card or without, and leaves out the starting point and the reconstructed sentences. Told by is the person someone named at sign-up as having told them about Glug, and Friends brought counts how many people named that person.")),
  ];
}

/** The Testers table: the sheet's columns, and with `full` (rows from people) who told
 *  them about Glug and the version and sentence columns, each row opening to the sentence history. */
function testersTable(rows, full) {
  const ran = (p) => typeof p.lastSeen === 'string' && p.lastSeen !== ''; // lastSeen is null only for a person with no events
  const columns = [
    {
      key: 'displayName', label: 'Name', value: nameOf,
      cell: (r) => el('td', { class: 'wrap' }, nameOf(r) ?? 'No name', r.isTest === true && [' ', el('span', { class: 'chip' }, 'test')]),
    },
    { key: 'signedUp', label: 'Signed up', fmt: day },
    { key: 'onboarded', label: 'Onboarded', fmt: (v) => (v ? 'Yes' : 'No'), value: (r) => (r.onboarded ? 1 : 0) },
    ...(full ? [
      { key: 'toldBy', label: 'Told by', value: (p) => textOf(p.toldBy) },
      { key: 'brought', label: 'Friends brought', num: true, fmt: int },
    ] : []),
    { key: 'menuScans', label: 'Wine list scans', num: true, fmt: int },
    { key: 'bottleScans', label: 'Bottle scans', num: true, fmt: int },
    { key: 'logs', label: 'Glugs', num: true, fmt: int },
    { key: 'wantToTry', label: 'Want to try', num: true, fmt: int },
    { key: 'lastActive', label: 'Last active', fmt: day },
    { key: 'daysSinceActive', label: 'Days since', num: true, fmt: int },
    { key: 'profileColours', label: 'Colors picked', fmt: (v) => v || NA, cls: 'nowrap' },
  ];
  if (full) {
    columns.push(
      {
        key: 'platform', label: 'Platform',
        value: (p) => (Object.hasOwn(PLATFORMS, p.platform) ? PLATFORMS[p.platform] : buildText(p.platform) || null),
      },
      {
        key: 'version', label: 'Version',
        value: (p) => (ran(p) ? versionText(p) : null),
        cell: (p) => (ran(p)
          ? el('td', { class: 'nowrap' }, versionText(p) ?? NA, p.channel === 'dev' && [' ', el('span', { class: 'chip' }, 'dev')])
          : el('td', { class: 'nowrap' }, 'No events', el('span', { class: 'cell-sub' }, NO_EVENTS_HINT))), // two lines, not more: the table scrolls sideways anyway
      },
      {
        key: 'lastSeen', label: 'Last seen in app', cls: 'nowrap',
        value: (p) => {
          const t = eventMs(p.lastSeen);
          return Number.isFinite(t) ? t : null;
        },
        fmt: (v, p) => (v === null ? NA : dayWord(p.lastSeen)),
      },
      {
        key: 'sentenceChanges', label: 'Sentence changes', num: true, fmt: int,
        value: (p) => historyOf(p).filter((s) => REAL_CHANGES.has(s.source)).length,
      },
      {
        key: 'tasteSentence', label: 'Current sentence', value: (p) => textOf(p.tasteSentence),
        cell: (p) => {
          const s = textOf(p.tasteSentence);
          return el('td', { class: 'sentence-cell' }, s ? el('span', { class: 'sentence-line', title: s }, s) : NA);
        },
      },
    );
  }
  return dataTable({
    id: 'testers',
    rows,
    // the name as shown, so "no name" finds the unnamed; who told them is there only with people
    search: (r) => `${nameOf(r) ?? 'No name'} ${textOf(r.toldBy) ?? ''} ${r.profileColours ?? ''}`,
    searchLabel: 'Search testers',
    emptyText: 'No testers yet.',
    columns,
    detail: full && personDetail,
    rowKey: full && ((p) => p.userId),
  });
}

/** The opened row: the sentence history, then the account delete (the By email route, moderation). */
function personDetail(p) {
  return [
    sentenceHistory(p),
    isId(p.userId) && el('div', { class: 'person-actions' }, actionRow([deleteAccountSpec(p.userId, nameOf(p))], `person:${p.userId}`)),
  ];
}

/** The opened row: every sentence the person has held, newest first (the server sends them
 *  oldest first), each with its date and where it came from. */
function sentenceHistory(p) {
  const steps = historyOf(p).reverse();
  if (steps.length === 0) return el('p', { class: 'history-empty' }, 'No taste sentence yet.');
  let noted = false;
  return [
    el('p', { class: 'history-head' }, 'Taste sentence, newest first'),
    el('ol', { class: 'history' }, steps.map((s) => {
      const t = eventMs(s.changedAt);
      const source = textOf(s.source);
      const label = source !== null && Object.hasOwn(SENTENCE_SOURCES, source) ? SENTENCE_SOURCES[source] : source ?? NA;
      const explain = source === 'reconstructed' && !noted; // the note goes with the first reconstructed row only
      if (explain) noted = true;
      return el('li', { class: 'history-step' },
        Number.isFinite(t)
          ? el('time', { class: 'history-date', datetime: new Date(t).toISOString(), title: eventInstant(t) }, seenDay(s.changedAt))
          : el('span', { class: 'history-date' }, NA),
        el('div', { class: 'history-body' },
          el('p', { class: 'history-sentence' }, textOf(s.sentence) ?? NA),
          el('p', { class: 'history-source' }, label),
          explain && el('p', { class: 'history-note' }, RECONSTRUCTED_NOTE)));
    })),
  ];
}

// ── Feedback ────────────────────────────────────────────────────────────────

const FEEDBACK = [
  { title: 'TestFlight feedback', path: ['App Store Connect', 'TestFlight', 'Feedback'], href: 'https://appstoreconnect.apple.com/apps/6791446035' },
  { title: 'App Store ratings and reviews', path: ['App Store Connect', 'Ratings and Reviews'], href: 'https://appstoreconnect.apple.com/apps/6791446035' },
  { title: 'Google Play ratings and reviews', path: ['Google Play Console', 'Ratings and reviews'], href: 'https://play.google.com/console' },
  { title: 'Email', path: ['The hello@glug-wine.com inbox'], href: 'https://mail.google.com' },
];

function viewFeedback() {
  return [
    intro('Where feedback arrives. Each link opens the console, and the path says where to go from there.'),
    card(null, el('ul', { class: 'links' }, FEEDBACK.map((f) => el('li', {},
      el('h2', { class: 'link-title' }, f.title),
      el('p', { class: 'path' }, f.path.join(' › ')),
      el('a', { href: f.href, target: '_blank', rel: 'noopener noreferrer' }, f.href.replace(/^https:\/\//, '')))))),
  ];
}

// ── Start ───────────────────────────────────────────────────────────────────

async function boot() {
  root = document.getElementById('app');
  if (!window.Chart || (!FIXTURE && !window.supabase?.createClient)) {
    root.append(el('p', { class: 'boot-error' }, 'A script did not load. Reload the page.'));
    return;
  }
  C = readColors();
  const Chart = window.Chart;
  Chart.defaults.font.family = "'Ysabeau Office', system-ui, -apple-system, sans-serif";
  Chart.defaults.font.size = 12;
  Chart.defaults.color = C.sage;
  try {
    await document.fonts.load("400 12px 'Ysabeau Office'"); // canvas text needs the face loaded first
  } catch {
    // the charts fall back to the system font
  }

  window.addEventListener('hashchange', () => {
    if (!shell.main) return;
    route();
    window.scrollTo(0, 0);
  });
  // the Builds panel closes on a press outside it and its button, and on Escape
  document.addEventListener('pointerdown', (e) => {
    if (shell.buildsPanel?.hidden === false && !shell.buildsMenu.contains(e.target)) setBuildsOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || shell.buildsPanel?.hidden !== false) return;
    setBuildsOpen(false);
    shell.builds.focus();
  });
  // the live Events feed asks only while the tab is visible, and catches up on return
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(pollTimer);
      pollTimer = null;
    } else {
      poll();
    }
  });

  if (FIXTURE) {
    document.title = 'glug admin (fixture)';
    startDashboard();
    return;
  }

  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { storageKey: 'glug-admin', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  sb.auth.onAuthStateChange((event) => {
    // signed out elsewhere, or the refresh token was revoked
    if (event === 'SIGNED_OUT' && state.me) {
      state.me = null;
      resetData();
      renderSignIn('You are signed out.');
    }
  });
  const { data } = await sb.auth.getSession();
  if (data?.session) startDashboard();
  else renderSignIn();
}

boot();
