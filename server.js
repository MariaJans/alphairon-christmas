// Alpha Iron Christmas invite — small server, no dependencies.
//
// Local:   node server.js   ->  http://localhost:3000   (answers saved in rsvps.json)
// Online:  set these environment variables on the host:
//   ADMIN_PASSWORD  password for the /admin dashboard (user name: admin)
//   SHEET_URL       Google Apps Script web-app URL (see google-apps-script.js)
//   SHEET_TOKEN     the same secret you put in the Apps Script
// With SHEET_URL set, answers are stored in the Google Sheet instead of rsvps.json.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'rsvps.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SHEET_URL = process.env.SHEET_URL || '';
const SHEET_TOKEN = process.env.SHEET_TOKEN || '';
const ONLINE = !!process.env.RENDER || process.env.NODE_ENV === 'production';

/* ---------- storage: Google Sheet when configured, local file otherwise ---------- */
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
  if (SHEET_URL) return (await sheet('GET')).rows;
  try { return JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch { return []; }
}
async function saveRsvp(entry) {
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
// Dashboard access. Online it is refused unless a password is configured.
function adminOk(req, res) {
  if (!ADMIN_PASSWORD) {
    if (!ONLINE) return true;
    send(res, 503, 'Dashboard disabled: set ADMIN_PASSWORD on the host.', 'text/plain');
    return false;
  }
  const given = Buffer.from((req.headers.authorization || '').replace(/^Basic\s+/i, ''), 'base64').toString();
  const pass = given.slice(given.indexOf(':') + 1);
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (given.includes(':') && crypto.timingSafeEqual(a, b)) return true;
  send(res, 401, 'Password required', 'text/plain', { 'WWW-Authenticate': 'Basic realm="Alpha Iron RSVPs"' });
  return false;
}
// Simple flood guard: 12 answers per minute per visitor.
const hits = new Map();
function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 12;
}

/* ---------- routes ---------- */
http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return page(res, 'index.html');
  if (req.method === 'GET' && p === '/healthz') return send(res, 200, 'ok', 'text/plain');

  if (req.method === 'GET' && (p === '/admin' || p === '/admin.html')) {
    if (adminOk(req, res)) page(res, 'admin.html');
    return;
  }
  if (req.method === 'GET' && p === '/api/rsvps') {
    if (!adminOk(req, res)) return;
    listRsvps().then(list => send(res, 200, list), err => {
      console.error(err.message);
      send(res, 502, { error: 'storage unavailable' });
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
}).listen(PORT, '0.0.0.0', () => {
  console.log('\n  Alpha Iron Christmas invite is running');
  console.log(`  Storage: ${SHEET_URL ? 'Google Sheet' : 'rsvps.json (local file)'}   Dashboard password: ${ADMIN_PASSWORD ? 'on' : 'off'}\n`);
  if (ONLINE) return;
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  On your phone:      http://${n.address}:${PORT}   (same Wi-Fi)`);
    }
  }
  console.log(`  Answers dashboard:  http://localhost:${PORT}/admin\n`);
});
