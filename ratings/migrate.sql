-- One statement per line: the deploy runs each one and ignores "duplicate column" on later deploys.
ALTER TABLE installs ADD COLUMN city TEXT;
ALTER TABLE installs ADD COLUMN region TEXT;
ALTER TABLE installs ADD COLUMN lat REAL;
ALTER TABLE installs ADD COLUMN lon REAL;
ALTER TABLE installs ADD COLUMN country TEXT;
ALTER TABLE installs ADD COLUMN installer TEXT;
ALTER TABLE installs ADD COLUMN pkg TEXT;
ALTER TABLE installs ADD COLUMN sig TEXT;
-- Where an Instant-tab shop tap came from: app (Android app), iphone / android / computer (web version)
ALTER TABLE shop_clicks ADD COLUMN src TEXT;
