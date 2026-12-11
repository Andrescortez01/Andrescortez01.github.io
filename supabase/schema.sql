-- Teacher app tables for Supabase.
-- Paste this whole file into the Supabase SQL editor and press Run.
-- It is safe to run again: tables are created only if they are missing,
-- and the access rules are replaced with the same rules.
--
-- What the rules do: a signed-in teacher can only read and change rows
-- where teacher_id is their own user id. One teacher cannot see another's classes.

create extension if not exists pgcrypto;

create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  class_id uuid not null references public.classes (id) on delete cascade,
  unique_user_id text,
  first_name text,
  last_name text,
  email text,
  display_name text,
  created_at timestamptz not null default now()
);

create table if not exists public.sheets (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  class_id uuid not null unique references public.classes (id) on delete cascade,
  name text not null,
  columns jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rows (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  sheet_id uuid not null references public.sheets (id) on delete cascade,
  student_id uuid references public.students (id) on delete set null,
  data jsonb not null default '{}'::jsonb,
  approved_at timestamptz,
  approved_by uuid references auth.users (id),
  source text,
  batch_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  class_id uuid references public.classes (id) on delete cascade,
  sheet_id uuid references public.sheets (id) on delete set null,
  action text not null,
  payload jsonb not null default '{}'::jsonb,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.checkin_settings (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  class_id uuid not null unique references public.classes (id) on delete cascade,
  threshold numeric not null default 70 check (threshold >= 0 and threshold <= 100),
  band numeric not null default 10 check (band >= 0 and band <= 100),
  template text not null default '',
  channel text not null default 'email' check (channel in ('email', 'text', 'both')),
  mode text not null default 'off' check (mode in ('off', 'approval')),
  episodes jsonb not null default '{}'::jsonb,
  status_before jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.outbox (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  class_id uuid not null references public.classes (id) on delete cascade,
  student_id uuid references public.students (id) on delete set null,
  student_name text,
  channel text,
  assignment text,
  score numeric,
  body text not null,
  status text not null default 'queued' check (status in ('queued', 'sent', 'skipped')),
  edited boolean not null default false,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists classes_teacher_idx on public.classes (teacher_id);
create index if not exists students_teacher_class_idx on public.students (teacher_id, class_id);
create unique index if not exists students_class_uid_idx
  on public.students (class_id, unique_user_id)
  where unique_user_id is not null and unique_user_id <> '';
create index if not exists sheets_teacher_idx on public.sheets (teacher_id);
create index if not exists rows_sheet_idx on public.rows (sheet_id, created_at);
create index if not exists rows_teacher_idx on public.rows (teacher_id);
create index if not exists rows_batch_idx on public.rows (batch_id);
create index if not exists audit_log_teacher_idx on public.audit_log (teacher_id, created_at desc);
create index if not exists audit_log_class_idx on public.audit_log (class_id, created_at desc);
create index if not exists checkin_teacher_idx on public.checkin_settings (teacher_id);
create index if not exists outbox_class_idx on public.outbox (class_id, created_at desc);
create index if not exists outbox_teacher_idx on public.outbox (teacher_id);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists sheets_touch_updated_at on public.sheets;
create trigger sheets_touch_updated_at
  before update on public.sheets
  for each row execute function public.touch_updated_at();

drop trigger if exists checkin_touch_updated_at on public.checkin_settings;
create trigger checkin_touch_updated_at
  before update on public.checkin_settings
  for each row execute function public.touch_updated_at();

revoke all on function public.touch_updated_at() from public;

-- Signed-in teachers only. The anon key cannot read these tables by itself.
grant usage on schema public to authenticated;
revoke all on table
  public.classes, public.students, public.sheets, public.rows,
  public.audit_log, public.checkin_settings, public.outbox
  from public, anon;
grant select, insert, update, delete on table
  public.classes, public.students, public.sheets, public.rows,
  public.audit_log, public.checkin_settings, public.outbox
  to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'classes', 'students', 'sheets', 'rows', 'audit_log', 'checkin_settings', 'outbox'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_update_own', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete_own', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (teacher_id = auth.uid())',
      t || '_select_own', t
    );
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (teacher_id = auth.uid())',
      t || '_insert_own', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated using (teacher_id = auth.uid()) with check (teacher_id = auth.uid())',
      t || '_update_own', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated using (teacher_id = auth.uid())',
      t || '_delete_own', t
    );
  end loop;
end $$;

-- Approved rows must be approved by the same teacher who owns them.
drop policy if exists rows_insert_own on public.rows;
create policy rows_insert_own on public.rows
  for insert to authenticated
  with check (
    teacher_id = auth.uid()
    and (approved_by is null or approved_by = auth.uid())
  );

drop policy if exists rows_update_own on public.rows;
create policy rows_update_own on public.rows
  for update to authenticated
  using (teacher_id = auth.uid())
  with check (
    teacher_id = auth.uid()
    and (approved_by is null or approved_by = auth.uid())
  );
