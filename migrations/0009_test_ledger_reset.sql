-- A single consented test-ledger reset is permitted. The receipt stays after deletion.
CREATE TABLE ledger_test_reset (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  permit TEXT NOT NULL,
  archived_id TEXT NOT NULL,
  previous_revision INTEGER NOT NULL,
  committed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

CREATE TRIGGER ledger_test_reset_guard BEFORE INSERT ON ledger_test_reset
WHEN NOT EXISTS (
  SELECT 1 FROM ledger_head h, workspace w
  WHERE h.revision=NEW.previous_revision AND h.mode='active' AND w.revision=0
)
BEGIN
  SELECT RAISE(ABORT,'test_reset_revision');
END;

-- The reset receipt only opens these deletes inside its own atomic batch. The
-- final statement advances the revision, immediately closing the guards again.
DROP TRIGGER ledger_event_no_delete;
CREATE TRIGGER ledger_event_no_delete BEFORE DELETE ON ledger_event
WHEN NOT EXISTS (SELECT 1 FROM ledger_test_reset r, ledger_head h WHERE r.previous_revision=h.revision)
BEGIN SELECT RAISE(ABORT,'append_only'); END;
DROP TRIGGER ledger_chart_no_delete;
CREATE TRIGGER ledger_chart_no_delete BEFORE DELETE ON ledger_chart
WHEN NOT EXISTS (SELECT 1 FROM ledger_test_reset r, ledger_head h WHERE r.previous_revision=h.revision)
BEGIN SELECT RAISE(ABORT,'append_only'); END;

DROP TRIGGER prevent_legacy_after_cutover;
CREATE TRIGGER prevent_legacy_after_cutover BEFORE INSERT ON operation
WHEN EXISTS (SELECT 1 FROM ledger_head WHERE mode<>'empty' OR revision>0)
BEGIN SELECT RAISE(ABORT,'ledger_active'); END;

CREATE TRIGGER ledger_test_reset_empty AFTER INSERT ON ledger_test_reset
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
  UPDATE ledger_head SET revision=revision+1,sequence=0,mode='empty',restore_id=NULL,restore_part=0,
    restore_hash=NULL,restore_through=NULL,restore_chart_parts=NULL,restore_metadata='{}';
END;
