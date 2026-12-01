ALTER TABLE ledger_original RENAME TO ledger_original_previous;
CREATE TABLE ledger_original (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL CHECK(mime IN ('application/pdf','image/png','image/jpeg','text/csv','application/json')),
  size INTEGER NOT NULL CHECK(size>0 AND size<=4194304),
  stored_at TEXT NOT NULL,
  revision INTEGER NOT NULL
) STRICT;
INSERT INTO ledger_original SELECT id,mime,size,stored_at,revision FROM ledger_original_previous;
DROP TABLE ledger_original_previous;
CREATE INDEX ledger_original_revision ON ledger_original(revision,id);
