-- Ensure Supabase service_role (and sb_secret_ keys) can access all tables, sequences, and RPCs
grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Public anon / publishable keys remain completely blocked
revoke all on all tables in schema public from anon, authenticated;
