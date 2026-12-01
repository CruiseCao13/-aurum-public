-- Preserve immutable ledger classification and allow account display preferences to change.
DROP TRIGGER ledger_chart_no_edit;
CREATE TRIGGER ledger_chart_financial_fields_no_edit BEFORE UPDATE ON ledger_chart
WHEN NEW.id IS NOT OLD.id
  OR json_remove(NEW.payload,'$.label','$.profile') IS NOT json_remove(OLD.payload,'$.label','$.profile')
  OR (json_type(OLD.payload,'$.profile.kind') IS NOT NULL
      AND json_extract(OLD.payload,'$.profile.kind') IS NOT json_extract(NEW.payload,'$.profile.kind'))
BEGIN
  SELECT RAISE(ABORT,'append_only');
END;
