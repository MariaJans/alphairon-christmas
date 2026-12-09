// RSVP storage in Postgres (used online when DATABASE_URL is set).
module.exports = pool => ({
  init: () => pool.query(`CREATE TABLE IF NOT EXISTS rsvps (
    phone_key   text PRIMARY KEY,
    name        text NOT NULL,
    phone       text NOT NULL,
    attending   text NOT NULL,
    guests      integer NOT NULL DEFAULT 0,
    answered_at text NOT NULL
  )`),
  list: async () => {
    const r = await pool.query('SELECT name, phone, attending, guests, answered_at FROM rsvps ORDER BY answered_at DESC');
    return r.rows.map(x => ({ name: x.name, phone: x.phone, attending: x.attending, guests: x.guests, at: x.answered_at }));
  },
  // same phone number = the guest changed their answer
  save: e => pool.query(
    `INSERT INTO rsvps (phone_key, name, phone, attending, guests, answered_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (phone_key) DO UPDATE SET name = $2, phone = $3, attending = $4, guests = $5, answered_at = $6`,
    [String(e.phone).replace(/\D/g, ''), e.name, e.phone, e.attending, e.guests, e.at])
});
