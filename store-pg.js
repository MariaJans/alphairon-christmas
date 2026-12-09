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
    await pool.query(`CREATE TABLE IF NOT EXISTS visits (
      visitor_id text PRIMARY KEY,
      first_seen text NOT NULL,
      last_seen  text NOT NULL,
      views      integer NOT NULL DEFAULT 0,
      opened     integer NOT NULL DEFAULT 0
    )`);
  },
  list: async () => {
    const r = await pool.query('SELECT name, phone, attending, guests, answered_at FROM rsvps ORDER BY answered_at DESC');
    return r.rows.map(x => ({ name: x.name, phone: x.phone, attending: x.attending, guests: x.guests, at: x.answered_at }));
  },
  // same phone number = the guest changed their answer
  save: e => pool.query(
    `INSERT INTO rsvps (phone_key, name, phone, attending, guests, answered_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (phone_key) DO UPDATE SET name = $2, phone = $3, attending = $4, guests = $5, answered_at = $6`,
    [String(e.phone).replace(/\D/g, ''), e.name, e.phone, e.attending, e.guests, e.at]),
  // one row per browser: how many times it loaded the page and tapped "Open invitation"
  visit: (vid, event, now) => pool.query(
    `INSERT INTO visits (visitor_id, first_seen, last_seen, views, opened) VALUES ($1, $2, $2, $3, $4)
     ON CONFLICT (visitor_id) DO UPDATE SET last_seen = $2, views = visits.views + $3, opened = visits.opened + $4`,
    [vid, now, event === 'view' ? 1 : 0, event === 'open' ? 1 : 0]),
  stats: async () => {
    const r = await pool.query('SELECT views, opened FROM visits');
    return {
      visitors: r.rows.length,
      views: r.rows.reduce((n, x) => n + Number(x.views), 0),
      opened: r.rows.filter(x => Number(x.opened) > 0).length
    };
  }
});
