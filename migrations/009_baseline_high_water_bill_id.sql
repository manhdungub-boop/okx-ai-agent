ALTER TABLE strategy_import_checkpoints ADD COLUMN baseline_high_water_bill_id TEXT
  CHECK (baseline_high_water_bill_id IS NULL OR length(baseline_high_water_bill_id) BETWEEN 1 AND 24);
