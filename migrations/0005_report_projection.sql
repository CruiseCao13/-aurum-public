CREATE TABLE ledger_report_baseline (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  through INTEGER NOT NULL
) STRICT;
INSERT INTO ledger_report_baseline SELECT 1,sequence FROM ledger_head;

CREATE TABLE ledger_report_day (
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  units TEXT NOT NULL,
  PRIMARY KEY(day,currency,kind,category)
) WITHOUT ROWID, STRICT;
