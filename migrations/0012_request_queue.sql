-- [fork] W31: what happened to a call in its gateway queue. NULL without a queue.
ALTER TABLE request_metrics ADD COLUMN queue_binding TEXT;
ALTER TABLE request_metrics ADD COLUMN queue_wait_ms INTEGER;
ALTER TABLE request_metrics ADD COLUMN queue_priority TEXT;
ALTER TABLE request_metrics ADD COLUMN queue_outcome TEXT;
CREATE INDEX IF NOT EXISTS idx_metrics_queue_ts
  ON request_metrics(organization_id, queue_binding, method, timestamp DESC)
  WHERE queue_binding IS NOT NULL;
