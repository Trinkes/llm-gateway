-- [fork] W32: evictions on the inference server, from its counters.
-- resolution_s 10:  increase since the previous sample (NULL when unknown:
--                   no previous sample, counter reset, gap). GPU eviction time
--                   may be counted late, so it can exceed 10 s.
-- resolution_s 600: SUM of the 10 s rows (NULL when all are NULL), not AVG.
-- Rows written before this migration stay NULL.
ALTER TABLE inference_samples ADD COLUMN gpu_evicted_s REAL;
ALTER TABLE inference_samples ADD COLUMN cache_evicted REAL;
