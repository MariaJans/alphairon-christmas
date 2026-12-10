// RSVP and visit storage in Postgres (used online when DATABASE_URL is set).
module.exports = pool => ({
  init: async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS rsvps (
      phone_key   text PRIMARY KEY,
      name        text NOT NULL,
      phone       text NOT NULL,
      attending   text NOT NULL,
      guests      integer NOT NULL DEFAULT 0,
      answered_at text NOT NULL
    )`);
    await pool.query('CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL)');
    await pool.query(`CREATE TABLE IF NOT EXISTS visitors (
      visitor_id text PRIMARY KEY,
      name       text NOT NULL,
      device     text NOT NULL,
      first_seen text NOT NULL,
      last_seen  text NOT NULL,
      views      integer NOT NULL DEFAULT 0,
      opened     integer NOT NULL DEFAULT 0
    )`);
  },
  getSetting: async key => {
    const r = await pool.query('SELECT value FROM settings WHERE key = $1', [key]);
    return r.rows.length ? r.rows[0].value : null;
  },
  setSetting: (key, value) => pool.query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [key, value]),
  list: async () => {
    const r = await pool.query('SELECT name, phone, attending, guests, answered_at FROM rsvps ORDER BY answered_at DESC');
    return r.rows.map(x => ({ name: x.name, phone: x.phone, attending: x.attending, guests: x.guests, at: x.answered_at }));
  },
  // same phone number = the guest changed their answer
  save: e => pool.query(
    `INSERT INTO rsvps (phone_key, name, phone, attending, guests, answered_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (phone_key) DO UPDATE SET name = $2, phone = $3, attending = $4, guests = $5, answered_at = $6`,
    [String(e.phone).replace(/\D/g, ''), e.name, e.phone, e.attending, e.guests, e.at]),
  // one row per browser: device, name when known, page loads and "Open invitation" taps
  visit: async (vid, event, now, name, device) => {
    await pool.query(
      `INSERT INTO visitors (visitor_id, name, device, first_seen, last_seen, views, opened) VALUES ($1, $5, $6, $2, $2, $3, $4)
       ON CONFLICT (visitor_id) DO UPDATE SET last_seen = $2, device = $6, views = visitors.views + $3, opened = visitors.opened + $4`,
      [vid, now, event === 'view' ? 1 : 0, event === 'open' ? 1 : 0, name, device]);
    if (name) await pool.query('UPDATE visitors SET name = $2 WHERE visitor_id = $1', [vid, name]);
  },
  stats: async () => {
    const r = await pool.query('SELECT name, device, first_seen, last_seen, views, opened FROM visitors ORDER BY last_seen DESC');
    return {
      visitors: r.rows.length,
      views: r.rows.reduce((n, x) => n + Number(x.views), 0),
      opened: r.rows.filter(x => Number(x.opened) > 0).length,
      list: r.rows.slice(0, 1000).map(x => ({ name: x.name, device: x.device, first: x.first_seen, last: x.last_seen, views: Number(x.views), opened: Number(x.opened) > 0 }))
    };
  }
});
