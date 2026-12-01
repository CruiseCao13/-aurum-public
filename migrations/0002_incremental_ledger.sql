CREATE TABLE ledger_head (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  revision INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('empty','active','restoring')),
  restore_id TEXT,
  restore_part INTEGER NOT NULL DEFAULT 0,
  restore_hash TEXT
) STRICT;
INSERT INTO ledger_head VALUES(1,0,0,'empty',NULL,0,NULL);

CREATE TABLE ledger_receipt (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  expected_mode TEXT NOT NULL
) STRICT;
CREATE TRIGGER ledger_revision BEFORE INSERT ON ledger_receipt
WHEN NEW.revision != (SELECT revision+1 FROM ledger_head)
  OR NEW.expected_mode != (SELECT mode FROM ledger_head)
BEGIN SELECT RAISE(ABORT,'ledger_revision'); END;
CREATE TRIGGER prevent_legacy_after_cutover BEFORE INSERT ON operation
WHEN (SELECT mode FROM ledger_head) != 'empty'
BEGIN SELECT RAISE(ABORT,'ledger_active'); END;
CREATE TRIGGER prevent_v2_over_legacy BEFORE UPDATE OF mode ON ledger_head
WHEN NEW.mode != 'empty' AND (SELECT revision FROM workspace) != 0
BEGIN SELECT RAISE(ABORT,'legacy_active'); END;

CREATE TABLE ledger_chart (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL
) STRICT;
CREATE TABLE ledger_event (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  posted TEXT,
  reverses TEXT UNIQUE REFERENCES ledger_event(id),
  payload TEXT NOT NULL
) STRICT;
CREATE TABLE ledger_source (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES ledger_event(id)
) STRICT;
CREATE TABLE ledger_line (
  seq INTEGER NOT NULL REFERENCES ledger_event(seq),
  account TEXT NOT NULL REFERENCES ledger_chart(id),
  PRIMARY KEY(account,seq)
) WITHOUT ROWID, STRICT;

-- SQLite uses decimal strings so neither SQLite REAL nor signed 64-bit overflow
-- can silently change a financial projection.
CREATE TABLE ledger_total (
  account TEXT PRIMARY KEY REFERENCES ledger_chart(id),
  units TEXT NOT NULL
) STRICT;
CREATE TABLE ledger_day (
  account TEXT NOT NULL REFERENCES ledger_chart(id),
  day TEXT NOT NULL,
  units TEXT NOT NULL,
  PRIMARY KEY(account,day)
) WITHOUT ROWID, STRICT;
CREATE TABLE ledger_month (
  month TEXT NOT NULL,
  currency TEXT NOT NULL,
  kind TEXT NOT NULL,
  units TEXT NOT NULL,
  PRIMARY KEY(month,currency,kind)
) WITHOUT ROWID, STRICT;

CREATE TRIGGER ledger_event_no_edit BEFORE UPDATE ON ledger_event BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER ledger_event_no_delete BEFORE DELETE ON ledger_event BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER ledger_chart_no_edit BEFORE UPDATE ON ledger_chart BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER ledger_chart_no_delete BEFORE DELETE ON ledger_chart BEGIN SELECT RAISE(ABORT,'append_only'); END;

ALTER TABLE ledger_head ADD COLUMN restore_through INTEGER;
ALTER TABLE ledger_head ADD COLUMN restore_chart_parts INTEGER;
