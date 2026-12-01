CREATE TABLE workspace (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision >= 0),
  payload TEXT NOT NULL
) STRICT;
INSERT INTO workspace VALUES (1,0,'{"schema":1,"prefs":{"theme":"system","language":"system","currency":"SGD","privacy":false},"accounts":[],"entries":[],"journal":{"version":2,"accounts":[],"events":[]},"history":[],"feedback":[],"snapshots":[]}');

CREATE TABLE operation (
  id TEXT PRIMARY KEY,
  previous_revision INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TRIGGER enforce_revision BEFORE INSERT ON operation
WHEN NEW.previous_revision != (SELECT revision FROM workspace WHERE singleton=1)
BEGIN
  SELECT RAISE(ABORT, 'aurum_revision_mismatch');
END;

CREATE TABLE chart (
  id TEXT PRIMARY KEY,
  currency TEXT NOT NULL CHECK (currency IN ('SGD','USD','CNY')),
  payload TEXT NOT NULL
) STRICT;
CREATE TABLE event (
  id TEXT PRIMARY KEY,
  posted TEXT,
  reverses TEXT UNIQUE REFERENCES event(id),
  payload TEXT NOT NULL
) STRICT;
CREATE INDEX event_posted ON event(posted,id);
CREATE TABLE posting (
  event_id TEXT NOT NULL REFERENCES event(id),
  account_id TEXT NOT NULL REFERENCES chart(id),
  units TEXT NOT NULL CHECK (length(units) BETWEEN 1 AND 31),
  PRIMARY KEY(event_id,account_id)
) STRICT;
CREATE INDEX posting_account ON posting(account_id,event_id);
CREATE TABLE event_source (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES event(id)
) STRICT;
CREATE TABLE evidence_document (
  id TEXT PRIMARY KEY CHECK (length(id) = 64),
  payload TEXT NOT NULL
) STRICT;
CREATE TABLE evidence_relation (
  document_id TEXT NOT NULL REFERENCES evidence_document(id),
  locator TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES event(id),
  PRIMARY KEY(document_id,locator,event_id)
) STRICT;
CREATE TABLE stored_file (
  id TEXT PRIMARY KEY REFERENCES evidence_document(id),
  mime TEXT NOT NULL CHECK (mime IN ('application/pdf','image/png','image/jpeg')),
  size INTEGER NOT NULL CHECK(size > 0 AND size <= 262144),
  stored_at TEXT NOT NULL
) STRICT;
CREATE TABLE throttle (
  slot TEXT PRIMARY KEY,
  hits INTEGER NOT NULL CHECK (hits > 0)
) STRICT;
CREATE TRIGGER event_no_edit BEFORE UPDATE ON event BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER event_no_delete BEFORE DELETE ON event BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER posting_no_edit BEFORE UPDATE ON posting BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER posting_no_delete BEFORE DELETE ON posting BEGIN SELECT RAISE(ABORT,'append_only'); END;
