-- This migration used to install the plv8 extension for jsonb_deep_merge_with_options. The merge
-- now runs in the backend (src/common/utils/jsonb-deep-merge), because managed PostgreSQL such as
-- DigitalOcean's does not offer plv8. Databases that ran the old version keep the extension
-- installed and unused; 20261221120000_drop_jsonb_deep_merge_function removes the function.
SELECT 1;
