-- Offline-first Exercises.
-- Run this once in the Supabase SQL Editor. It is safe to run again.
--
-- Sets and cardio sessions are now created on the phone first and sent to the
-- database later. Each one gets its id on the phone ("client_id"), so if the
-- same entry is sent twice (a retry on a bad connection) it is stored once.
-- Existing rows get a fresh id automatically.

alter table public.sets
  add column if not exists client_id uuid not null default gen_random_uuid();
create unique index if not exists sets_user_client_idx
  on public.sets (user_id, client_id);

alter table public.cardio_sessions
  add column if not exists client_id uuid not null default gen_random_uuid();
create unique index if not exists cardio_sessions_user_client_idx
  on public.cardio_sessions (user_id, client_id);
