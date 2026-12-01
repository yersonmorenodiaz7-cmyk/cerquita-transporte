-- v14: Quejas y reclamos (casos con versión de la otra parte, plazo, soluciones y conformidad)

-- Cupones personales (reposición por reclamo): solo los puede usar la persona indicada
alter table public.promotions add column if not exists for_user uuid references public.profiles(id);

create or replace function private.promo_eval(p_code text, p_user uuid, p_fare integer, p_cat text DEFAULT NULL::text, OUT promo_id uuid, OUT discount integer, OUT reason text)
 RETURNS record LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
declare pr public.promotions; n int;
begin
  select * into pr from public.promotions pm where pm.code = upper(trim(p_code));
  if not found or not pr.active or pr.audience <> 'passenger' then reason := 'Código no válido'; return; end if;
  if pr.for_user is not null and pr.for_user is distinct from p_user then reason := 'Código no válido'; return; end if;
  if now() < pr.starts_at or (pr.ends_at is not null and now() > pr.ends_at) then reason := 'El código no está vigente'; return; end if;
  if not private.promo_window_ok(pr, p_cat) then reason := 'Esta promoción no aplica en este horario o servicio'; return; end if;
  if pr.max_uses is not null and pr.uses >= pr.max_uses then reason := 'El código ya se agotó'; return; end if;
  select count(*) into n from public.promo_redemptions rr where rr.promo_id = pr.id and rr.user_id = p_user;
  if n >= pr.max_uses_per_user then reason := 'Ya usaste este código'; return; end if;
  if pr.kind = 'first_ride' and exists (select 1 from public.rides r where r.passenger_id = p_user and r.status = 'completed') then
    reason := 'Esta promoción es solo para tu primer viaje'; return;
  end if;
  if p_fare < pr.min_fare then reason := 'Este código aplica desde viajes de $' || pr.min_fare; return; end if;
  discount := case pr.discount_type when 'percent' then round(p_fare * pr.value / 100.0) else pr.value end;
  if pr.max_discount is not null then discount := least(discount, pr.max_discount); end if;
  discount := least(discount, p_fare);
  promo_id := pr.id;
end $function$;

-- Los cupones personales nunca se muestran en Cerquita Domicilios
create or replace function public.trip_promos_public()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', p.code, 'description', p.description,
           'discount_type', p.discount_type, 'value', p.value,
           'max_discount', p.max_discount, 'min_fare', p.min_fare,
           'ends_at', p.ends_at)), '[]'::jsonb)
  from public.promotions p
  where p.active and p.show_domicilios and p.kind = 'code' and p.for_user is null
    and coalesce(p.audience, 'passenger') = 'passenger'
    and p.code is not null
    and (p.starts_at is null or p.starts_at <= now())
    and (p.ends_at is null or p.ends_at > now())
    and (p.max_uses is null or p.uses < p.max_uses);
$$;
revoke all on function public.trip_promos_public() from public, anon, authenticated;
grant execute on function public.trip_promos_public() to service_role;

-- Nuevas columnas del caso
alter table public.claims
  add column if not exists case_no bigint generated always as identity,
  add column if not exists reporter_role text,
  add column if not exists against_user uuid references public.profiles(id),
  add column if not exists party_question text,
  add column if not exists party_requested_at timestamptz,
  add column if not exists party_response text,
  add column if not exists party_response_at timestamptz,
  add column if not exists due_at timestamptz,
  add column if not exists actions jsonb not null default '[]'::jsonb,
  add column if not exists coupon_code text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references public.profiles(id),
  add column if not exists satisfied boolean,
  add column if not exists feedback_at timestamptz,
  add column if not exists reopened int not null default 0;

-- Suma días hábiles (lunes a viernes)
create or replace function private.add_business_days(p_from timestamptz, p_days int)
returns timestamptz language plpgsql immutable set search_path to '' as $$
declare d timestamptz := p_from; n int := 0;
begin
  while n < p_days loop
    d := d + interval '1 day';
    if extract(isodow from d at time zone 'America/Bogota') < 6 then n := n + 1; end if;
  end loop;
  return d;
end $$;

-- Al crear: completa quién reporta, contra quién, plazo, y evita que el usuario ponga campos del administrador
create or replace function private.claim_before_insert()
returns trigger language plpgsql security definer set search_path to '' as $$
declare r public.rides; duid uuid; my_drv uuid;
begin
  new.kind := coalesce(nullif(trim(new.kind), ''), 'Otro');
  if new.kind not in ('Cobro', 'Conductor', 'Trato', 'Seguridad', 'Objeto olvidado', 'Pasajero', 'Otro') then new.kind := 'Otro'; end if;
  new.status := 'open'; new.resolution := null; new.actions := '[]'::jsonb; new.coupon_code := null;
  new.resolved_at := null; new.resolved_by := null; new.satisfied := null; new.feedback_at := null; new.reopened := 0;
  new.party_question := null; new.party_requested_at := null; new.party_response := null; new.party_response_at := null;
  new.due_at := private.add_business_days(now(), 15);
  new.against_user := null; new.reporter_role := 'pasajero';
  if new.ride_id is not null then
    select * into r from public.rides where id = new.ride_id;
    select d.user_id into duid from public.drivers d where d.id = r.driver_id;
    if new.user_id = r.passenger_id then
      new.reporter_role := 'pasajero'; new.against_user := duid;
    elsif new.user_id = duid then
      new.reporter_role := 'conductor'; new.against_user := r.passenger_id;
    end if;
  else
    select d.id into my_drv from public.drivers d where d.user_id = new.user_id limit 1;
    if my_drv is not null and exists (select 1 from public.profiles p where p.id = new.user_id and p.role = 'conductor') then
      new.reporter_role := 'conductor';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists claims_before_insert on public.claims;
create trigger claims_before_insert before insert on public.claims for each row execute function private.claim_before_insert();

-- Casos en los que me piden mi versión (la otra parte)
create or replace function public.my_party_claims()
returns table(id uuid, case_no bigint, kind text, description text, party_question text, party_response text, created_at timestamptz, status public.case_status)
language sql stable security definer set search_path to '' as $$
  select c.id, c.case_no, c.kind, c.description, c.party_question, c.party_response, c.created_at, c.status
  from public.claims c
  where c.against_user = (select auth.uid()) and c.party_requested_at is not null
  order by c.created_at desc limit 50
$$;

create or replace function public.claim_party_respond(p_claim uuid, p_text text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if char_length(trim(coalesce(p_text, ''))) < 5 then raise exception 'Escribe tu versión (mínimo 5 letras)'; end if;
  update public.claims set party_response = left(trim(p_text), 800), party_response_at = now()
   where id = p_claim and against_user = (select auth.uid()) and party_requested_at is not null and status <> 'resolved';
  if not found then raise exception 'Este caso ya no admite respuesta'; end if;
end $$;

-- Conformidad de quien reportó; si no quedó conforme, el caso se reabre
create or replace function public.claim_feedback(p_claim uuid, p_ok boolean)
returns void language plpgsql security definer set search_path to '' as $$
begin
  update public.claims set satisfied = p_ok, feedback_at = now(),
         status = case when p_ok then status else 'open'::public.case_status end,
         reopened = reopened + case when p_ok then 0 else 1 end
   where id = p_claim and user_id = (select auth.uid()) and status = 'resolved' and feedback_at is null;
  if not found then raise exception 'No se pudo registrar tu respuesta'; end if;
end $$;

-- Administrador: pedir la versión de la otra parte
create or replace function public.admin_claim_request_party(p_claim uuid, p_question text)
returns void language plpgsql security definer set search_path to '' as $$
declare c public.claims;
begin
  if not private.has_role(array['operador','supervisor','admin']::public.app_role[]) then raise exception 'No autorizado'; end if;
  select * into c from public.claims where id = p_claim;
  if not found then raise exception 'Caso no encontrado'; end if;
  if c.against_user is null then raise exception 'Este caso no tiene otra parte (no está unido a un viaje)'; end if;
  update public.claims set party_question = nullif(trim(p_question), ''), party_requested_at = now(),
         status = 'in_review' where id = p_claim;
  insert into public.notifications (user_id, title, body) values (c.against_user,
    '📝 Cuéntanos tu versión · caso #' || c.case_no,
    'Recibimos un reporte sobre un viaje tuyo. Entra a Menú → Mis reclamos y cuéntanos qué pasó.');
end $$;

-- Administrador: resolver con soluciones y respuesta
create or replace function public.admin_claim_resolve(p_claim uuid, p_response text, p_coupon integer default null,
  p_debit integer default null, p_warn boolean default false, p_suspend_hours integer default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare c public.claims; r public.rides; drv uuid; duid uuid; acts jsonb := '[]'::jsonb; code text; msg text;
begin
  if not private.has_role(array['operador','supervisor','admin']::public.app_role[]) then raise exception 'No autorizado'; end if;
  if char_length(trim(coalesce(p_response, ''))) < 5 then raise exception 'Escribe la respuesta para el usuario'; end if;
  select * into c from public.claims where id = p_claim for update;
  if not found then raise exception 'Caso no encontrado'; end if;
  if c.status = 'resolved' then raise exception 'Este caso ya está resuelto'; end if;
  if coalesce(p_coupon, 0) > 0 or coalesce(p_debit, 0) > 0 or coalesce(p_suspend_hours, 0) > 0 then
    if not private.has_role(array['supervisor','admin']::public.app_role[]) then
      raise exception 'Solo supervisores y administradores pueden dar cupones, descontar saldo o suspender';
    end if;
  end if;
  if c.ride_id is not null then
    select * into r from public.rides where id = c.ride_id;
    drv := r.driver_id;
    select d.user_id into duid from public.drivers d where d.id = drv;
  end if;

  if coalesce(p_coupon, 0) > 0 then
    if c.reporter_role <> 'pasajero' then raise exception 'El cupón de reposición es solo para pasajeros'; end if;
    code := 'REPO' || upper(substr(md5(gen_random_uuid()::text), 1, 6));
    insert into public.promotions (code, description, discount_type, value, max_uses, max_uses_per_user, audience, kind, for_user, ends_at, active, created_by)
    values (code, 'Reposición por el caso #' || c.case_no, 'fixed', p_coupon, 1, 1, 'passenger', 'code', c.user_id, now() + interval '60 days', true, (select auth.uid()));
    acts := acts || jsonb_build_object('t', 'cupon', 'monto', p_coupon, 'codigo', code);
  end if;

  if coalesce(p_debit, 0) > 0 then
    if drv is null or c.reporter_role <> 'pasajero' then raise exception 'Solo se puede descontar al conductor de un viaje reportado por el pasajero'; end if;
    perform private.apply_wallet(drv, -p_debit, 'ajuste', c.ride_id, null, 'Descuento por reclamo #' || c.case_no);
    insert into public.audit_log (actor, action, entity, entity_id, detail)
    values ((select auth.uid()), 'WALLET', 'drivers', drv::text, jsonb_build_object('amount', -p_debit, 'claim', c.case_no));
    insert into public.notifications (user_id, title, body) values (duid, '💸 Descuento por reclamo #' || c.case_no,
      'Se descontaron $' || p_debit || ' de tu saldo por un reclamo de un pasajero.');
    acts := acts || jsonb_build_object('t', 'descuento', 'monto', p_debit);
  end if;

  if p_warn then
    if c.against_user is null then raise exception 'Este caso no tiene a quién advertir'; end if;
    insert into public.notifications (user_id, title, body) values (c.against_user, '⚠️ Advertencia · caso #' || c.case_no,
      'Recibimos un reclamo sobre tu viaje. Te pedimos cumplir las normas de CERQUITA; si se repite, tu cuenta puede ser suspendida.');
    acts := acts || jsonb_build_object('t', 'advertencia');
  end if;

  if coalesce(p_suspend_hours, 0) > 0 then
    if drv is null or c.reporter_role <> 'pasajero' then raise exception 'Solo se puede suspender al conductor de un viaje reportado por el pasajero'; end if;
    perform public.admin_suspend_driver(drv, p_suspend_hours, 'Reclamo #' || c.case_no);
    acts := acts || jsonb_build_object('t', 'suspension', 'horas', p_suspend_hours);
  end if;

  update public.claims set status = 'resolved', resolution = left(trim(p_response), 1500), actions = acts, coupon_code = code,
         resolved_at = now(), resolved_by = (select auth.uid()), satisfied = null, feedback_at = null
   where id = p_claim;

  msg := left(trim(p_response), 160) || case when code is not null then ' Tu cupón: ' || code || '.' else '' end;
  insert into public.notifications (user_id, title, body) values (c.user_id, '✅ Respuesta a tu reclamo #' || c.case_no, msg);
  return jsonb_build_object('acciones', acts, 'cupon', code);
end $$;

revoke all on function public.my_party_claims(), public.claim_party_respond(uuid, text), public.claim_feedback(uuid, boolean),
  public.admin_claim_request_party(uuid, text), public.admin_claim_resolve(uuid, text, integer, integer, boolean, integer) from public, anon;
grant execute on function public.my_party_claims(), public.claim_party_respond(uuid, text), public.claim_feedback(uuid, boolean),
  public.admin_claim_request_party(uuid, text), public.admin_claim_resolve(uuid, text, integer, integer, boolean, integer) to authenticated;
