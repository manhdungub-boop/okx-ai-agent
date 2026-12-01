-- Persist the incremental recovery count separately from the complete evidence archive size.
-- Existing attestations remain NULL because their exact incremental count cannot be inferred safely.
ALTER TABLE demo_history_recovery_attestations
  ADD COLUMN recovered_rows INTEGER CHECK (recovered_rows IS NULL OR recovered_rows >= 0);
