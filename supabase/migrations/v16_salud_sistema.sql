-- v16: Salud del sistema (errores de la app, estado de servicios y revisión automática cada 15 min)

-- Errores que la app reporta sola (se agrupan por huella para no llenar la base)
create table if not exists public.app_errors (
  id uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,
  message text not null,
  stack text,
  screen text,
  platform text,
  os_version text,
  app_version text,
  last_user uuid references public.profiles(id) on delete set null,
  count int not null default 1,
  users int not null default 1,
  status text not null default 'new' check (status in ('new', 'seen', 'fixed')),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
alter table public.app_errors enable row level security;
drop policy if exists app_errors_staff on public.app_errors;
create policy app_errors_staff on public.app_errors for select to authenticated
  using (private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]));

create or replace function public.report_app_error(p_message text, p_stack text default null, p_screen text default null,
  p_platform text default null, p_os text default null, p_version text default null)
returns void language plpgsql security definer set search_path to '' as $$
declare fp text; first_line text; u uuid := (select auth.uid());
begin
  if coalesce(trim(p_message), '') = '' then return; end if;
  first_line := split_part(coalesce(p_stack, ''), E'\n', 2);
  fp := md5(left(trim(p_message), 300) || '|' || left(first_line, 200) || '|' || coalesce(p_version, ''));
  insert into public.app_errors (fingerprint, message, stack, screen, platform, os_version, app_version, last_user)
  values (fp, left(trim(p_message), 500), left(p_stack, 3000), left(p_screen, 80), left(p_platform, 20), left(p_os, 40), left(p_version, 20), u)
  on conflict (fingerprint) do update set count = public.app_errors.count + 1,
    users = public.app_errors.users + case when excluded.last_user is distinct from public.app_errors.last_user then 1 else 0 end,
    last_user = excluded.last_user, last_seen = now(), os_version = excluded.os_version,
    status = case when public.app_errors.status = 'fixed' then 'new' else public.app_errors.status end
  where public.app_errors.last_seen < now() - interval '2 seconds';
end $$;
revoke all on function public.report_app_error(text, text, text, text, text, text) from public;
grant execute on function public.report_app_error(text, text, text, text, text, text) to anon, authenticated;

create or replace function public.admin_error_status(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]) then raise exception 'No autorizado'; end if;
  update public.app_errors set status = p_status where id = p_id;
end $$;
revoke all on function public.admin_error_status(uuid, text) from public, anon;
grant execute on function public.admin_error_status(uuid, text) to authenticated;

-- Estado actual de cada servicio y registro de revisiones
create table if not exists public.health_status (
  service text primary key,
  label text not null,
  status text not null check (status in ('ok', 'warn', 'down')),
  detail text,
  ms int,
  checked_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);
create table if not exists public.health_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  overall text not null,
  results jsonb not null,
  manual boolean not null default false
);
alter table public.health_status enable row level security;
alter table public.health_runs enable row level security;
drop policy if exists health_status_staff on public.health_status;
create policy health_status_staff on public.health_status for select to authenticated
  using (private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]));
drop policy if exists health_runs_staff on public.health_runs;
create policy health_runs_staff on public.health_runs for select to authenticated
  using (private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]));

-- Datos internos que la revisión necesita (solo el servidor)
create or replace function public.health_db_stats()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'viajes_trabados', (select count(*) from public.rides where status = 'searching' and expires_at < now() - interval '10 minutes'),
    'recargas_pendientes', (select count(*) from public.topups where status = 'pending' and created_at < now() - interval '1 hour' and created_at > now() - interval '2 days'),
    'celulares_con_avisos', (select count(*) from public.push_tokens),
    'avisos_24h', (select count(*) from public.notifications where created_at > now() - interval '24 hours'),
    'errores_24h', (select coalesce(sum(case when last_seen > now() - interval '24 hours' then 1 else 0 end), 0) from public.app_errors where status <> 'fixed'),
    'errores_nuevos', (select count(*) from public.app_errors where status = 'new'),
    'errores_mapa_24h', (select count(*) from public.app_errors where last_seen > now() - interval '24 hours' and status <> 'fixed' and message ilike '%map%'),
    'conductores_en_linea', (select count(*) from public.drivers where online),
    'viajes_ultima_hora', (select count(*) from public.rides where created_at > now() - interval '1 hour'),
    'reclamos_por_vencer', (select count(*) from public.claims where status <> 'resolved' and due_at < now() + interval '3 days'),
    'soporte_sin_responder', (select count(*) from public.support_tickets where status = 'open' and updated_at < now() - interval '24 hours'),
    'cron_fallos_24h', (select count(*) from cron.job_run_details where status = 'failed' and start_time > now() - interval '24 hours')
  )
$$;
revoke all on function public.health_db_stats() from public, anon, authenticated;
grant execute on function public.health_db_stats() to service_role;

-- Llave interna para que solo la revisión programada (o el panel) pueda activar la función
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'health_cron_key') then
    perform vault.create_secret(encode(gen_random_bytes(24), 'hex'), 'health_cron_key', 'Llave interna de la revisión de salud');
  end if;
end $$;

create or replace function public.health_key_ok(p_key text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'health_cron_key' and decrypted_secret = p_key)
$$;
revoke all on function public.health_key_ok(text) from public, anon, authenticated;
grant execute on function public.health_key_ok(text) to service_role;

create or replace function private.health_call(p_manual boolean default false)
returns void language plpgsql security definer set search_path to '' as $$
declare k text;
begin
  select decrypted_secret into k from vault.decrypted_secrets where name = 'health_cron_key';
  perform net.http_post(url := 'https://bwcluuunbaxpmdpscekg.supabase.co/functions/v1/salud',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-health-key', k),
    body := jsonb_build_object('manual', p_manual), timeout_milliseconds := 30000);
end $$;

create or replace function public.admin_health_run()
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]) then raise exception 'No autorizado'; end if;
  perform private.health_call(true);
end $$;
revoke all on function public.admin_health_run() from public, anon;
grant execute on function public.admin_health_run() to authenticated;

-- Revisión automática cada 15 minutos y limpieza del registro (30 días)
select cron.unschedule(jobid) from cron.job where jobname in ('cerquita-salud', 'cerquita-salud-limpieza');
select cron.schedule('cerquita-salud', '*/15 * * * *', $$select private.health_call(false)$$);
select cron.schedule('cerquita-salud-limpieza', '30 3 * * *', $$delete from public.health_runs where ran_at < now() - interval '30 days'$$);
