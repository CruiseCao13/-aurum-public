CREATE TABLE ledger_evidence (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  payload TEXT NOT NULL
) STRICT;
INSERT INTO ledger_evidence VALUES(1,'{"version":1,"documents":[],"batches":[],"links":[],"decisions":[]}');

CREATE TABLE ledger_legacy_metadata (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  payload TEXT NOT NULL
) STRICT;

CREATE TABLE ledger_original (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL CHECK(mime IN ('application/pdf','image/png','image/jpeg','text/csv','application/json')),
  size INTEGER NOT NULL CHECK(size>0 AND size<=2097152),
  stored_at TEXT NOT NULL,
  revision INTEGER NOT NULL
) STRICT;
CREATE INDEX ledger_original_revision ON ledger_original(revision,id);
CREATE INDEX ledger_event_posted ON ledger_event(posted,seq);

ALTER TABLE ledger_head ADD COLUMN restore_metadata TEXT NOT NULL DEFAULT '{}';

CREATE INDEX ledger_event_activity ON ledger_event(
  coalesce(json_extract(payload,'$.dates.activity.date'),posted,''),
  coalesce(strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(payload,'$.dates.activity.instant')),''),
  seq
);
