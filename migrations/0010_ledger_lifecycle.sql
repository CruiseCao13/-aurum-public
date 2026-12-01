CREATE TABLE ledger_data_change (
  id TEXT PRIMARY KEY,
  previous_revision INTEGER NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK(action IN ('reset','restore')),
  recovery_id TEXT NOT NULL,
  source_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TRIGGER ledger_data_change_guard BEFORE INSERT ON ledger_data_change
WHEN NOT EXISTS (
  SELECT 1 FROM ledger_head h, workspace w
  WHERE h.revision=NEW.previous_revision AND h.mode<>'restoring' AND w.revision=0
)
BEGIN SELECT RAISE(ABORT,'data_revision_changed'); END;

-- A replacement batch records its receipt before clearing and closes the
-- deletion guard by advancing the monotonically increasing revision.
DROP TRIGGER ledger_test_reset_empty;
DROP TRIGGER ledger_event_no_delete;
CREATE TRIGGER ledger_event_no_delete BEFORE DELETE ON ledger_event
WHEN NOT EXISTS (SELECT 1 FROM ledger_data_change c, ledger_head h WHERE c.previous_revision=h.revision)
BEGIN SELECT RAISE(ABORT,'append_only'); END;
DROP TRIGGER ledger_chart_no_delete;
CREATE TRIGGER ledger_chart_no_delete BEFORE DELETE ON ledger_chart
WHEN NOT EXISTS (SELECT 1 FROM ledger_data_change c, ledger_head h WHERE c.previous_revision=h.revision)
BEGIN SELECT RAISE(ABORT,'append_only'); END;

CREATE TABLE ledger_backup_preferences (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),
  active_archive TEXT
) STRICT;

CREATE TABLE ledger_hidden_backup (
  id TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TRIGGER ledger_data_change_clear AFTER INSERT ON ledger_data_change
BEGIN
  DELETE FROM ledger_original;
  UPDATE ledger_evidence SET payload='{"version":1,"documents":[],"batches":[],"links":[],"decisions":[]}';
  DELETE FROM ledger_legacy_metadata;
  DELETE FROM ledger_source;
  DELETE FROM ledger_line;
  DELETE FROM ledger_event;
  DELETE FROM ledger_total;
  DELETE FROM ledger_day;
  DELETE FROM ledger_month;
  DELETE FROM ledger_report_day;
  UPDATE ledger_report_baseline SET through=0;
  DELETE FROM ledger_chart;
  DELETE FROM ledger_receipt;
END;

CREATE TABLE tiger_market_control (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL CHECK(generation>=0)
) STRICT;
INSERT INTO tiger_market_control VALUES(1,0);

CREATE TABLE moomoo_account_control (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL CHECK(generation>=0)
) STRICT;
INSERT INTO moomoo_account_control VALUES(1,0);

CREATE TABLE ledger_backup_index (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX ledger_backup_current ON ledger_backup_index(revision,created_at);
