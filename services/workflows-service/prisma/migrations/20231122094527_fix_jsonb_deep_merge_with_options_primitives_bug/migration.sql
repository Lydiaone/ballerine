-- This migration used to create jsonb_deep_merge_with_options, a plv8 function. Its JavaScript now
-- runs in the backend (src/common/utils/jsonb-deep-merge), because managed PostgreSQL such as
-- DigitalOcean's does not offer plv8. 20261221120000_drop_jsonb_deep_merge_function removes the
-- function from databases that ran the old version.
SELECT 1;
