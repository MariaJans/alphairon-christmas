// Alpha Iron Christmas invite — small server, no dependencies.
//
// Local:   node server.js   ->  http://localhost:3000   (answers saved in rsvps.json)
// Online:  set these environment variables on the host:
//   ADMIN_PASSWORD  password for the /admin dashboard (user name: admin)
//   DATABASE_URL    Postgres connection string; answers are stored in the database
// render.yaml sets both of these up automatically on Render.
// Optional alternative to the database: SHEET_URL + SHEET_TOKEN store answers in a
// Google Sheet instead (see google-apps-script.js).

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'rsvps.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const SHEET_URL = process.env.SHEET_URL || '';
const SHEET_TOKEN = process.env.SHEET_TOKEN || '';
const ONLINE = !!process.env.RENDER || process.env.NODE_ENV === 'production';

/* ---------- storage: database, else Google Sheet, else local file ---------- */
const db = DATABASE_URL ? require('./store-pg')(new (require('pg').Pool)({ connectionString: DATABASE_URL, max: 3 })) : null;
const digits = s => String(s).replace(/\D/g, '');

async function sheet(method, body) {
  const url = method === 'GET' ? SHEET_URL + '?token=' + encodeURIComponent(SHEET_TOKEN) : SHEET_URL;
  const res = await fetch(url, {
    method,
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
    ...(body ? { headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ ...body, token: SHEET_TOKEN }) } : {})
  });
  const data = await res.json();          // throws if Google returned an error page
  if (!res.ok || data.error) throw new Error('sheet: ' + (data.error || res.status));
  return data;
}
async function listRsvps() {
  if (db) return db.list();
  if (SHEET_URL) return (await sheet('GET')).rows;
  try { return JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch { return []; }
}
async function saveRsvp(entry) {
  if (db) { await db.save(entry); return; }
  if (SHEET_URL) { await sheet('POST', entry); return; }
  const list = await listRsvps();
  const i = list.findIndex(r => digits(r.phone) === digits(entry.phone));
  if (i >= 0) list[i] = entry; else list.push(entry);     // same phone = updated answer
  fs.writeFileSync(DATA, JSON.stringify(list, null, 2));
}

/* ---------- helpers ---------- */
function send(res, code, body, type, extra) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function page(res, file) {
  fs.readFile(path.join(__dirname, file), (err, buf) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, buf, 'text/html; charset=utf-8');
  });
}
/* ---------- dashboard password ----------
   Starts as ADMIN_PASSWORD from the host. The owner can change it from the dashboard;
   the new one is kept as a salted scrypt hash in the database (never in plain text).
   Forgotten it? Change ADMIN_PASSWORD on the host: a new value there replaces the
   dashboard-set password. */
const SETTINGS = path.join(__dirname, 'settings.json');
const envFp = crypto.createHash('sha256').update('fp:' + ADMIN_PASSWORD).digest('hex');
let pwOverride = null;
async function readSetting(key) {
  if (db) return db.getSetting(key);
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))[key] || null; } catch { return null; }
}
async function writeSetting(key, value) {
  if (db) return db.setSetting(key, value);
  let all = {};
  try { all = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch {}
  all[key] = value;
  fs.writeFileSync(SETTINGS, JSON.stringify(all));
}
async function loadPassword() {
  let o = null;
  try { o = JSON.parse(await readSetting('admin_password')); } catch {}
  pwOverride = o && o.envFp === envFp && o.salt && o.hash ? o : null;   // host value changed -> host wins
}
function passwordOk(pass) {
  if (pwOverride) {
    const given = crypto.scryptSync(pass, Buffer.from(pwOverride.salt, 'hex'), 32);
    return crypto.timingSafeEqual(given, Buffer.from(pwOverride.hash, 'hex'));
  }
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
async function changePassword(next) {
  const salt = crypto.randomBytes(16);
  const o = { salt: salt.toString('hex'), hash: crypto.scryptSync(next, salt, 32).toString('hex'), envFp };
  await writeSetting('admin_password', JSON.stringify(o));
  pwOverride = o;
}
const authFails = new Map();   // slows down password guessing: 15 wrong tries per 10 minutes per visitor
function tooManyFails(req, add) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const now = Date.now();
  const recent = (authFails.get(ip) || []).filter(t => now - t < 600000);
  if (add) recent.push(now);
  authFails.set(ip, recent);
  if (authFails.size > 5000) authFails.clear();
  return recent.length >= 15;
}

// Dashboard access. Online it is refused unless a password is configured.
function adminOk(req, res) {
  if (!ADMIN_PASSWORD) {
    if (!ONLINE) return true;
    send(res, 503, 'Dashboard disabled: set ADMIN_PASSWORD on the host.', 'text/plain');
    return false;
  }
  const given = Buffer.from((req.headers.authorization || '').replace(/^Basic\s+/i, ''), 'base64').toString();
  const pass = given.slice(given.indexOf(':') + 1);
  if (tooManyFails(req, false)) { send(res, 429, 'Too many wrong passwords. Try again in 10 minutes.', 'text/plain'); return false; }
  if (given.includes(':') && passwordOk(pass)) return true;
  if (given.includes(':')) tooManyFails(req, true);
  send(res, 401, 'Password required', 'text/plain', { 'WWW-Authenticate': 'Basic realm="Alpha Iron RSVPs"' });
  return false;
}
// Simple flood guard: 12 answers (or 40 visit signals) per minute per visitor.
const hits = new Map();
function limited(req, kind = 'rsvp', max = 12) {
  const ip = kind + String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > max;
}

/* ---------- visit counting ----------
   The invite page sends a random per-browser id when it loads ("view"), when the guest
   taps Open invitation ("open") and when they answer ("rsvp"). With it we keep the kind
   of device and, when known, the guest's name (from a personal ?to=Name link or from
   their RSVP). No IP address is stored. Uptime monitors and bots don't run the page's
   script, so they aren't counted. */
function deviceOf(ua) {
  ua = String(ua || '');
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(ua) ? 'Windows PC' : /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux PC' : 'Other device';
  const browser = /Instagram/.test(ua) ? 'Instagram' : /FBAN|FBAV/.test(ua) ? 'Facebook' : /WhatsApp/.test(ua) ? 'WhatsApp'
    : /Edg(A|iOS)?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return browser ? device + ' · ' + browser : device;
}
const VISITS = path.join(__dirname, 'visits.json');
let localVisits = null;
async function recordVisit(vid, event, name, device) {
  const now = new Date().toISOString();
  if (db) return db.visit(vid, event, now, name, device);
  if (!localVisits) { try { localVisits = JSON.parse(fs.readFileSync(VISITS, 'utf8')); } catch { localVisits = {}; } }
  const v = localVisits[vid] || (localVisits[vid] = { name: '', device, first: now, views: 0, opened: 0 });
  if (event === 'view') v.views++; else if (event === 'open') v.opened++;
  if (name) v.name = name;
  v.device = device; v.last = now;
  if (!ONLINE) fs.writeFileSync(VISITS, JSON.stringify(localVisits));
}
async function visitStats() {
  if (db) return db.stats();
  if (!localVisits) { try { localVisits = JSON.parse(fs.readFileSync(VISITS, 'utf8')); } catch { localVisits = {}; } }
  const all = Object.values(localVisits);
  return {
    visitors: all.length, views: all.reduce((n, v) => n + v.views, 0), opened: all.filter(v => v.opened > 0).length,
    list: all.map(v => ({ name: v.name, device: v.device, first: v.first, last: v.last, views: v.views, opened: v.opened > 0 }))
      .sort((a, b) => String(b.last).localeCompare(String(a.last)))
  };
}

/* ---------- routes ---------- */
const server = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const method = req.method === 'HEAD' ? 'GET' : req.method;   // uptime monitors use HEAD

  if (method === 'GET' && (p === '/' || p === '/index.html')) return page(res, 'index.html');
  if (method === 'GET' && p === '/healthz') return send(res, 200, 'ok', 'text/plain');

  if (method === 'GET' && (p === '/admin' || p === '/admin.html')) {
    if (adminOk(req, res)) page(res, 'admin.html');
    return;
  }
  if (method === 'GET' && p === '/api/rsvps') {
    if (!adminOk(req, res)) return;
    listRsvps().then(list => send(res, 200, list), err => {
      console.error(err.message);
      send(res, 502, { error: 'storage unavailable' });
    });
    return;
  }

  if (method === 'GET' && p === '/api/stats') {
    if (!adminOk(req, res)) return;
    visitStats().then(s => send(res, 200, s), err => {
      console.error(err.message);
      send(res, 502, { error: 'storage unavailable' });
    });
    return;
  }
  if (req.method === 'POST' && p === '/api/password') {
    if (!ADMIN_PASSWORD) return send(res, 400, { error: 'No password is set up on this server.' });
    if (!adminOk(req, res)) return;
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 2000) req.destroy(); });
    req.on('end', () => {
      let d;
      try { d = JSON.parse(raw); } catch { return send(res, 400, { error: 'bad json' }); }
      const current = String(d.current || ''), next = String(d.next || '');
      if (!passwordOk(current)) { tooManyFails(req, true); return send(res, 403, { error: 'The current password is not correct.' }); }
      if (next.length < 8 || next.length > 100) return send(res, 400, { error: 'The new password must be 8 to 100 characters.' });
      if (/[^\x20-\x7e]/.test(next) || next.includes(':')) return send(res, 400, { error: 'Use letters, numbers and symbols only, without a colon (:).' });
      changePassword(next).then(() => send(res, 200, { ok: true }), err => {
        console.error(err.message);
        send(res, 502, { error: 'Could not save the new password.' });
      });
    });
    return;
  }
  if (req.method === 'POST' && p === '/api/visit') {
    if (limited(req, 'visit', 40)) return send(res, 429, { error: 'too many requests' });
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 500) req.destroy(); });
    req.on('end', () => {
      let d;
      try { d = JSON.parse(raw); } catch { return send(res, 400, { error: 'bad json' }); }
      if (!/^[a-z0-9]{12,40}$/.test(String(d.vid)) || !['view', 'open', 'rsvp'].includes(d.event)) {
        return send(res, 400, { error: 'invalid' });
      }
      const name = String(d.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
      recordVisit(d.vid, d.event, name, deviceOf(req.headers['user-agent'])).then(() => send(res, 200, { ok: true }), err => {
        console.error(err.message);
        send(res, 502, { error: 'could not save' });
      });
    });
    return;
  }

  if (req.method === 'POST' && p === '/api/rsvp') {
    if (limited(req)) return send(res, 429, { error: 'too many requests' });
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 5000) req.destroy(); });
    req.on('end', () => {
      let d;
      try { d = JSON.parse(raw); } catch { return send(res, 400, { error: 'bad json' }); }
      const name = String(d.name || '').trim().slice(0, 80);
      const phone = String(d.phone || '').trim().slice(0, 25);
      const attending = d.attending === 'yes' ? 'yes' : d.attending === 'no' ? 'no' : null;
      const guests = attending === 'yes' ? Math.max(0, Math.min(5, parseInt(d.guests, 10) || 0)) : 0;
      if (name.length < 2 || digits(phone).length < 6 || !attending) {
        return send(res, 400, { error: 'invalid' });
      }
      saveRsvp({ name, phone, attending, guests, at: new Date().toISOString() }).then(() => {
        console.log(`RSVP  ${attending.toUpperCase().padEnd(3)}  ${guests ? '+' + guests : ''}`);
        send(res, 200, { ok: true });
      }, err => {
        console.error(err.message);
        send(res, 502, { error: 'could not save' });   // the page tells the guest to try again
      });
    });
    return;
  }
  send(res, 404, 'Not found', 'text/plain');
});

(db ? db.init() : Promise.resolve()).then(loadPassword).then(() => server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  Alpha Iron Christmas invite is running');
  console.log(`  Storage: ${db ? 'database' : SHEET_URL ? 'Google Sheet' : 'rsvps.json (local file)'}   Dashboard password: ${ADMIN_PASSWORD ? 'on' : 'off'}\n`);
  if (ONLINE) return;
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  On your phone:      http://${n.address}:${PORT}   (same Wi-Fi)`);
    }
  }
  console.log(`  Answers dashboard:  http://localhost:${PORT}/admin\n`);
})).catch(err => { console.error('Could not start:', err.message); process.exit(1); });
