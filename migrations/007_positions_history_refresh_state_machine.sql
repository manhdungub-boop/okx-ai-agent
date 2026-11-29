ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN last_successful_high_water_u_time TEXT;
ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN target_high_water_u_time TEXT;
ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN in_progress_after_u_time TEXT;
ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN cycle_max_u_time TEXT;
ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN status TEXT NOT NULL DEFAULT 'IDLE'
    CHECK (status IN ('IDLE','RUNNING','COMPLETE','HISTORY_GAP'));
ALTER TABLE okx_demo_positions_history_refresh_state
  ADD COLUMN cycle_started_at INTEGER;
UPDATE okx_demo_positions_history_refresh_state
SET last_successful_high_water_u_time = (
  SELECT CAST(MAX(updated_at) AS TEXT)
  FROM okx_demo_positions_history
  WHERE inst_id = CASE
    WHEN okx_demo_positions_history_refresh_state.stream_key LIKE '%BTC-USDT-SWAP' THEN 'BTC-USDT-SWAP'
    ELSE 'ETH-USDT-SWAP'
  END
)
WHERE last_successful_high_water_u_time IS NULL;
