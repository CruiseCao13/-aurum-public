-- Index daily projections in chart order without rebuilding or modifying ledger records.
CREATE INDEX IF NOT EXISTS ledger_day_by_date ON ledger_day(day,account);
