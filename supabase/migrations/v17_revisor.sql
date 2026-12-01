-- v17: Revisor automático (hallazgos, arreglos con autorización y deshacer)
create table if not exists public.findings (
  id uuid primary key default gen_random_uuid(),
  finding_no bigint generated always as identity,
  source_key text not null unique,
  kind text not null check (kind in ('datos', 'codigo', 'servicio')),
  title text not null,
  simple text,
  diagnosis text,
  review text,
  fix_type text not null default 'manual' check (fix_type in ('accion', 'codigo', 'manual')),
  action_key text,
  pr_number int,
  pr_url text,
  edits jsonb,
  merge_sha text,
  status text not null default 'pendiente' check (status in ('pendiente', 'aplicado', 'verificado', 'fallo', 'deshecho', 'rechazado', 'resuelto_solo')),
  undo_data jsonb,
  result text,
  occurrences int not null default 1,
  checks_after int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  applied_at timestamptz,
  verified_at timestamptz,
  emailed_at timestamptz
);
alter table public.findings enable row level security;
drop policy if exists findings_staff on public.findings;
create policy findings_staff on public.findings for select to authenticated
  using (private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]));

-- Arreglos de datos seguros, cada uno guarda cómo deshacerse
create or replace function private.repair_run(p_action text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare ids uuid[]; oids uuid[]; n int := 0;
begin
  case p_action
    when 'cerrar_solicitudes_vencidas' then
      select array_agg(id) into ids from public.rides where status = 'searching' and expires_at < now();
      select array_agg(id) into oids from public.offers where status = 'pending' and ride_id = any (coalesce(ids, '{}'));
      update public.offers set status = 'rejected' where id = any (coalesce(oids, '{}'));
      update public.rides set status = 'expired' where id = any (coalesce(ids, '{}'));
      n := coalesce(array_length(ids, 1), 0);
      return jsonb_build_object('filas', n, 'undo', jsonb_build_object('rides', to_jsonb(coalesce(ids, '{}')), 'offers', to_jsonb(coalesce(oids, '{}'))));
    when 'desconectar_sin_ubicacion' then
      select array_agg(d.id) into ids from public.drivers d where d.online and not exists
        (select 1 from public.driver_locations l where l.driver_id = d.id and l.updated_at > now() - interval '10 minutes');
      update public.drivers set online = false where id = any (coalesce(ids, '{}'));
      n := coalesce(array_length(ids, 1), 0);
      return jsonb_build_object('filas', n, 'undo', jsonb_build_object('drivers', to_jsonb(coalesce(ids, '{}'))));
    else raise exception 'Arreglo desconocido: %', p_action;
  end case;
end $$;

create or replace function private.repair_undo(p_action text, p_undo jsonb)
returns int language plpgsql security definer set search_path to '' as $$
declare n int := 0;
begin
  case p_action
    when 'cerrar_solicitudes_vencidas' then
      update public.rides set status = 'searching' where status = 'expired'
        and id in (select (jsonb_array_elements_text(coalesce(p_undo->'rides', '[]')))::uuid);
      get diagnostics n = row_count;
      update public.offers set status = 'pending' where status = 'rejected'
        and id in (select (jsonb_array_elements_text(coalesce(p_undo->'offers', '[]')))::uuid);
    when 'desconectar_sin_ubicacion' then
      update public.drivers set online = true where not online
        and id in (select (jsonb_array_elements_text(coalesce(p_undo->'drivers', '[]')))::uuid);
      get diagnostics n = row_count;
    else n := 0;
  end case;
  return n;
end $$;

-- Decisión del administrador sobre arreglos de datos (los de código pasan por la función «aplicar»)
create or replace function public.admin_finding_decide(p_id uuid, p_decision text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare f public.findings; r jsonb; n int;
begin
  if not private.has_role(array['supervisor','admin']::public.app_role[]) then raise exception 'Solo supervisores y administradores pueden autorizar arreglos'; end if;
  select * into f from public.findings where id = p_id for update;
  if not found then raise exception 'Hallazgo no encontrado'; end if;
  if p_decision = 'rechazar' then
    if f.status <> 'pendiente' then raise exception 'Este hallazgo ya fue decidido'; end if;
    update public.findings set status = 'rechazado', decided_by = (select auth.uid()), decided_at = now(), updated_at = now() where id = p_id;
    return jsonb_build_object('ok', true);
  end if;
  if f.fix_type <> 'accion' then raise exception 'Este arreglo se aplica desde la función de código'; end if;
  if p_decision = 'aprobar' then
    if f.status not in ('pendiente', 'fallo') then raise exception 'Este hallazgo ya fue decidido'; end if;
    if f.action_key = 'revisar_recargas_wompi' then
      -- El panel ya llamó a Wompi; aquí solo se registra
      update public.findings set status = 'aplicado', decided_by = (select auth.uid()), decided_at = now(), applied_at = now(),
        checks_after = 0, result = 'Recargas revisadas con Wompi', updated_at = now() where id = p_id;
      return jsonb_build_object('ok', true);
    end if;
    r := private.repair_run(f.action_key);
    update public.findings set status = 'aplicado', decided_by = (select auth.uid()), decided_at = now(), applied_at = now(), checks_after = 0,
      undo_data = r->'undo', result = 'Arreglo aplicado: ' || (r->>'filas') || ' registros', updated_at = now() where id = p_id;
    insert into public.audit_log (actor, action, entity, entity_id, detail)
    values ((select auth.uid()), 'ARREGLO', 'findings', p_id::text, jsonb_build_object('accion', f.action_key, 'filas', r->>'filas'));
    return jsonb_build_object('ok', true, 'filas', r->>'filas');
  elsif p_decision = 'deshacer' then
    if f.status not in ('aplicado', 'verificado', 'fallo') then raise exception 'No hay nada que deshacer'; end if;
    if f.undo_data is null then raise exception 'Este arreglo no se puede deshacer'; end if;
    n := private.repair_undo(f.action_key, f.undo_data);
    update public.findings set status = 'deshecho', result = 'Deshecho por el administrador (' || n || ' registros restaurados)', updated_at = now() where id = p_id;
    insert into public.audit_log (actor, action, entity, entity_id, detail)
    values ((select auth.uid()), 'DESHACER', 'findings', p_id::text, jsonb_build_object('accion', f.action_key, 'filas', n));
    return jsonb_build_object('ok', true, 'filas', n);
  end if;
  raise exception 'Decisión no válida';
end $$;
revoke all on function public.admin_finding_decide(uuid, text) from public, anon;
grant execute on function public.admin_finding_decide(uuid, text) to authenticated;

-- Deshacer automático de un arreglo de datos que no funcionó (lo usa el revisor)
create or replace function public.revisor_auto_undo(p_id uuid)
returns int language plpgsql security definer set search_path to '' as $$
declare f public.findings; n int := 0;
begin
  select * into f from public.findings where id = p_id for update;
  if f.fix_type = 'accion' and f.undo_data is not null and f.status in ('aplicado', 'fallo') then
    n := private.repair_undo(f.action_key, f.undo_data);
  end if;
  update public.findings set status = 'deshecho', result = 'El arreglo no funcionó y se deshizo automáticamente', updated_at = now() where id = p_id;
  return n;
end $$;
revoke all on function public.revisor_auto_undo(uuid) from public, anon, authenticated;
grant execute on function public.revisor_auto_undo(uuid) to service_role;

-- Nivel del usuario (lo usa la función «aplicar» para verificar permisos)
create or replace function public.my_staff_level()
returns int language sql stable security definer set search_path to '' as $$
  select case when private.has_role(array['admin']::public.app_role[]) then 3
              when private.has_role(array['supervisor']::public.app_role[]) then 2
              when private.has_role(array['operador']::public.app_role[]) then 1 else 0 end
$$;
grant execute on function public.my_staff_level() to authenticated;

-- Llamar al revisor (cada hora y desde el panel)
create or replace function private.revisor_call(p_manual boolean default false)
returns void language plpgsql security definer set search_path to '' as $$
declare k text;
begin
  select decrypted_secret into k from vault.decrypted_secrets where name = 'health_cron_key';
  perform net.http_post(url := 'https://bwcluuunbaxpmdpscekg.supabase.co/functions/v1/revisor',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-health-key', k),
    body := jsonb_build_object('manual', p_manual), timeout_milliseconds := 120000);
end $$;

create or replace function public.admin_revisor_run()
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]) then raise exception 'No autorizado'; end if;
  perform private.revisor_call(true);
end $$;
revoke all on function public.admin_revisor_run() from public, anon;
grant execute on function public.admin_revisor_run() to authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'cerquita-revisor';
select cron.schedule('cerquita-revisor', '5 * * * *', $$select private.revisor_call(false)$$);
