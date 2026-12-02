-- Knewdle NOW star ratings: one row per (shop, phone). Stars only, no text, no names.
CREATE TABLE IF NOT EXISTS ratings (
  shop    TEXT NOT NULL,      -- the app's shop key, e.g. "kairusushi.com@35.42,-80.86"
  device  TEXT NOT NULL,      -- random ID made by the app on install (not tied to a person)
  stars   INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  updated TEXT NOT NULL,      -- ISO date of the last change
  PRIMARY KEY (shop, device)
);
CREATE INDEX IF NOT EXISTS ratings_by_device ON ratings (device, updated);

-- Simple abuse limits: how many ratings one network address sent today (address stored only as a hash).
CREATE TABLE IF NOT EXISTS limits (
  who   TEXT NOT NULL,
  day   TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (who, day)
);

-- "This shop is closed" reports: one per (shop, phone). A shop is hidden for everyone once 2+ phones report it.
CREATE TABLE IF NOT EXISTS reports (
  shop    TEXT NOT NULL,
  device  TEXT NOT NULL,
  kind    TEXT NOT NULL DEFAULT 'closed',
  name    TEXT,                -- the shop's name as shown in the app (for the reviewer)
  updated TEXT NOT NULL,
  PRIMARY KEY (shop, device, kind)
);

-- Leaderboards (opt-in). Only a nickname and totals; never which shops or when.
CREATE TABLE IF NOT EXISTS lb_players (
  device      TEXT PRIMARY KEY,   -- random install ID (same one as ratings)
  nick        TEXT NOT NULL,
  nick_norm   TEXT NOT NULL UNIQUE,
  joined      TEXT NOT NULL,
  hidden      INTEGER NOT NULL DEFAULT 0,   -- 1 = removed from the boards by the app owner
  month       TEXT,                         -- "2026-10": the month month_shops counts
  month_shops INTEGER NOT NULL DEFAULT 0,
  all_shops   INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  updated     TEXT
);
CREATE INDEX IF NOT EXISTS lb_by_month ON lb_players (month, month_shops);
CREATE INDEX IF NOT EXISTS lb_by_all ON lb_players (all_shops);
CREATE INDEX IF NOT EXISTS lb_by_streak ON lb_players (best_streak);

-- Install alerts for the developer: one row per phone (its random install ID), the first time the app opens.
-- The Play install source tag (e.g. "instagram" / "qr"), when, and (from Nov 2026) the city Cloudflare places the
-- phone's network in, rounded to ~1 km (city/region/lat/lon columns are added by migrate.sql). Nothing about the person.
CREATE TABLE IF NOT EXISTS installs (
  device TEXT PRIMARY KEY,
  src    TEXT NOT NULL,
  medium TEXT NOT NULL,
  day    TEXT NOT NULL,
  ts     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS installs_day ON installs (day);

-- Shop insights for the shops' monthly reports (Knewdle NOW 1.17+). Totals only, per shop per day:
-- seen (in someone's results), open (page opened), go ("Let's go!"), site, menu, share, call, stamp (verified visit),
-- bowl (a logged style). No device IDs, no locations of people, no history of who went where.
CREATE TABLE IF NOT EXISTS shop_stats (
  shop TEXT NOT NULL,
  day  TEXT NOT NULL,
  kind TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shop, day, kind)
);
CREATE INDEX IF NOT EXISTS shop_stats_day ON shop_stats (day);
CREATE TABLE IF NOT EXISTS shop_info (
  shop    TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  lat     REAL,
  lon     REAL,
  updated TEXT
);
-- New vs repeat visitors: v is a code that changes every month (a hash of the install ID, the month and a secret),
-- so a visitor can't be followed from one month to the next.
CREATE TABLE IF NOT EXISTS shop_visitors (
  shop  TEXT NOT NULL,
  month TEXT NOT NULL,
  v     TEXT NOT NULL,
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shop, month, v)
);
-- Busiest times (stamps by weekday 0=Mon and hour) and what people ordered (logged bowl styles), per month.
CREATE TABLE IF NOT EXISTS shop_hours (
  shop  TEXT NOT NULL,
  month TEXT NOT NULL,
  dow   INTEGER NOT NULL,
  hour  INTEGER NOT NULL,
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shop, month, dow, hour)
);
CREATE TABLE IF NOT EXISTS shop_bowls (
  shop  TEXT NOT NULL,
  month TEXT NOT NULL,
  style TEXT NOT NULL,
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shop, month, style)
);
-- Shops the developer confirmed are still open (from Knewdle Pulse); they beat automatic "may be closed" warnings.
CREATE TABLE IF NOT EXISTS dev_open (
  id    TEXT PRIMARY KEY,
  entry TEXT NOT NULL,
  label TEXT,
  at    TEXT NOT NULL
);
-- Shops the developer pulled down from Knewdle Pulse (not a ramen spot, or gone). Applied live by the app via /overrides.
CREATE TABLE IF NOT EXISTS dev_hide (
  id    TEXT PRIMARY KEY,
  entry TEXT NOT NULL,
  label TEXT,
  at    TEXT NOT NULL
);
-- Address fixes from Knewdle Pulse: {n, la, lo (the listing as published), a, nla, nlo (the right address and spot)}.
CREATE TABLE IF NOT EXISTS dev_fix (
  id    TEXT PRIMARY KEY,
  entry TEXT NOT NULL,
  label TEXT,
  at    TEXT NOT NULL
);
-- Taps on the Instant tab's shopping links (immi). who = monthly-salted hash of the phone, only to cap spam.
CREATE TABLE IF NOT EXISTS shop_clicks (
  ts   INTEGER NOT NULL,
  day  TEXT NOT NULL,
  item TEXT NOT NULL,
  host TEXT NOT NULL,
  who  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shop_clicks_who_day ON shop_clicks (who, day);
-- Knewdle NOW Featured: PayPal plan/webhook IDs per mode (sandbox/live), and every shop subscription.
CREATE TABLE IF NOT EXISTS paypal_config (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS featured_subs (
  sub_id       TEXT PRIMARY KEY,
  mode         TEXT NOT NULL,
  shop         TEXT NOT NULL,
  name         TEXT,
  la           REAL,
  lo           REAL,
  address      TEXT,
  tier         TEXT NOT NULL,
  founding     INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL,
  paid_through INTEGER,
  activated_at INTEGER,
  payer        TEXT,
  paused       INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER,
  last_payment INTEGER
);
CREATE INDEX IF NOT EXISTS featured_subs_mode ON featured_subs (mode, status);

-- Get Featured funnel: who opened the sign-up page for which shop, and which plan they picked (no personal data;
-- v is a random id made by the page for that browser tab, only used to avoid repeat alerts).
CREATE TABLE IF NOT EXISTS featured_events (
  ts    INTEGER NOT NULL,
  day   TEXT NOT NULL,
  e     TEXT NOT NULL,
  shop  TEXT,
  name  TEXT,
  tier  TEXT,
  src   TEXT,
  v     TEXT
);
CREATE INDEX IF NOT EXISTS featured_events_ts ON featured_events (ts);

-- Verified bowl ratings: one 1-5 rating per phone per shop per ramen style (only offered after a Passport stamp
-- with that bowl logged). Averages are published per shop and style with 3+ ratings.
CREATE TABLE IF NOT EXISTS bowl_ratings (
  shop    TEXT NOT NULL,
  device  TEXT NOT NULL,
  style   TEXT NOT NULL,
  stars   INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  updated TEXT NOT NULL,
  PRIMARY KEY (shop, device, style)
);
CREATE INDEX IF NOT EXISTS bowl_ratings_by_device ON bowl_ratings (device, updated);

-- The web version (docs/now/): one row per browser per day (an anonymous random ID kept in that browser),
-- browsers that saved it to the home screen, and scans of the shop-kit QR codes (docs/go/).
CREATE TABLE IF NOT EXISTS web_visits (
  day        TEXT NOT NULL,
  device     TEXT NOT NULL,
  standalone INTEGER NOT NULL DEFAULT 0,
  src        TEXT,
  PRIMARY KEY (day, device)
);
CREATE TABLE IF NOT EXISTS web_saved (
  device TEXT PRIMARY KEY,
  day    TEXT NOT NULL,
  ts     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS qr_scans (
  day  TEXT NOT NULL,
  shop TEXT NOT NULL,
  os   TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, shop, os)
);

-- Shops' own public Instagram account and email, read from their own websites by the weekly styles job.
-- Private (only Pulse reads it), for Pulse's Outreach queue, where every message is sent by hand.
CREATE TABLE IF NOT EXISTS shop_contacts (
  site    TEXT PRIMARY KEY,   -- the shop's website key (host, or host + path), as in styles.json
  ig      TEXT,
  email   TEXT,
  updated TEXT NOT NULL
);
-- Who has been sent their shop kit, and how (so the queue skips them, on any phone).
CREATE TABLE IF NOT EXISTS outreach (
  shop    TEXT NOT NULL,      -- shop key
  channel TEXT NOT NULL,      -- 'ig' | 'email' | 'skip'
  ts      INTEGER NOT NULL,
  PRIMARY KEY (shop, channel)
);
