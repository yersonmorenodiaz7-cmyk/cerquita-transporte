-- CERQUITA v12: modo plataforma gratis + promociones para pasajeros y conductores.
-- Todo es aditivo: el modo gratis queda APAGADO y las promociones existentes siguen igual.

-- ===== 1. Modo gratis =====
alter table public.settings
  add column if not exists free_mode boolean not null default false,
  add column if not exists free_until timestamptz,
  add column if not exists free_message text;

create or replace function private.free_active() returns boolean
language sql stable security definer set search_path to '' as $$
  select coalesce((select s.free_mode and (s.free_until is null or now() < s.free_until) from public.settings s where s.id = 1), false)
$$;

-- ===== 2. Promociones: nuevos tipos =====
alter table public.promotions
  add column if not exists audience text not null default 'passenger',
  add column if not exists kind text not null default 'code',
  add column if not exists weekdays int[],
  add column if not exists hour_from int,
  add column if not exists hour_to int,
  add column if not exists category text,
  add column if not exists goal_trips int,
  add column if not exists goal_period text,
  add column if not exists bonus_amount int,
  add column if not exists commission_pct numeric;
alter table public.promotions alter column discount_type drop not null, alter column value drop not null;
alter table public.promotions
  add constraint promotions_audience_check check (audience in ('passenger','driver')),
  add constraint promotions_kind_check check (coalesce(
    (audience = 'passenger' and kind in ('code','auto','first_ride') and discount_type is not null and value is not null)
    or (audience = 'driver' and kind = 'welcome_bonus' and bonus_amount > 0)
    or (audience = 'driver' and kind = 'trip_goal' and bonus_amount > 0 and goal_trips > 0 and goal_period in ('day','week','month'))
    or (audience = 'driver' and kind = 'commission' and commission_pct >= 0 and commission_pct < 100), false)),
  add constraint promotions_hours_check check ((hour_from is null or hour_from between 0 and 23) and (hour_to is null or hour_to between 0 and 24));

-- Las promociones que no son "código" reciben un código interno automático.
create or replace function private.promo_before_insert() returns trigger
language plpgsql set search_path to '' as $$
begin
  if new.kind <> 'code' and coalesce(new.code, '') = '' then
    new.code := 'AUTO' || upper(substr(md5(gen_random_uuid()::text), 1, 8));
  end if;
  return new;
end $$;
drop trigger if exists promo_before_insert on public.promotions;
create trigger promo_before_insert before insert on public.promotions for each row execute function private.promo_before_insert();

-- ¿La promoción está vigente ahora (fechas, días, horas, categoría)?
create or replace function private.promo_window_ok(pr public.promotions, p_cat text) returns boolean
language plpgsql stable set search_path to '' as $$
declare t timestamp := now() at time zone 'America/Bogota'; h int := extract(hour from t);
begin
  if not pr.active or now() < pr.starts_at or (pr.ends_at is not null and now() > pr.ends_at) then return false; end if;
  if pr.category is not null and p_cat is not null and pr.category <> p_cat then return false; end if;
  if pr.weekdays is not null and array_length(pr.weekdays, 1) > 0 and not (extract(isodow from t)::int = any (pr.weekdays)) then return false; end if;
  if pr.hour_from is not null and pr.hour_to is not null then
    if pr.hour_from <= pr.hour_to then
      if not (h >= pr.hour_from and h < pr.hour_to) then return false; end if;
    elsif not (h >= pr.hour_from or h < pr.hour_to) then return false; end if;
  end if;
  return true;
end $$;

-- ===== 3. Evaluación de descuentos de pasajero (reemplaza la anterior, ahora con categoría) =====
drop function if exists private.promo_eval(text, uuid, integer);
create or replace function private.promo_eval(p_code text, p_user uuid, p_fare integer, p_cat text default null,
  out promo_id uuid, out discount integer, out reason text)
language plpgsql stable security definer set search_path to '' as $$
declare pr public.promotions; n int;
begin
  select * into pr from public.promotions pm where pm.code = upper(trim(p_code));
  if not found or not pr.active or pr.audience <> 'passenger' then reason := 'Código no válido'; return; end if;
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
end $$;

-- La mejor promoción automática (por día/hora o primer viaje) para este pasajero.
create or replace function private.best_auto_promo(p_user uuid, p_fare integer, p_cat text,
  out code text, out discount integer, out description text)
language plpgsql stable security definer set search_path to '' as $$
declare pr public.promotions; ev record;
begin
  discount := 0;
  for pr in select * from public.promotions where audience = 'passenger' and kind in ('auto','first_ride') and active loop
    select * into ev from private.promo_eval(pr.code, p_user, p_fare, p_cat);
    if ev.reason is null and ev.discount > discount then
      code := pr.code; discount := ev.discount; description := pr.description;
    end if;
  end loop;
end $$;

create or replace function public.best_auto_promo(p_fare integer, p_cat text default null) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare b record;
begin
  if (select auth.uid()) is null then raise exception 'No autenticado'; end if;
  select * into b from private.best_auto_promo((select auth.uid()), p_fare, p_cat);
  if b.code is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'code', b.code, 'discount', b.discount, 'description', b.description);
end $$;
grant execute on function public.best_auto_promo(integer, text) to authenticated;

create or replace function public.check_promo(p_code text, p_fare integer) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare ev record;
begin
  if (select auth.uid()) is null then raise exception 'No autenticado'; end if;
  select * into ev from private.promo_eval(p_code, (select auth.uid()), p_fare);
  if ev.reason is not null then return jsonb_build_object('ok', false, 'message', ev.reason); end if;
  return jsonb_build_object('ok', true, 'discount', ev.discount);
end $$;

-- ===== 4. Comisión del conductor (gratis → plan → general, y la promo de comisión si es menor) =====
create or replace function private.driver_pct(p_driver uuid) returns numeric
language plpgsql stable security definer set search_path to '' as $$
declare pct numeric; promo numeric; cat text;
begin
  if private.free_active() then return 0; end if;
  select p.commission_pct into pct from public.driver_subscriptions ds join public.plans p on p.id = ds.plan_id
    where ds.driver_id = p_driver and ds.ends_at > now() order by ds.ends_at desc limit 1;
  pct := coalesce(pct, (select s.commission_pct from public.settings s where s.id = 1));
  select d.category::text into cat from public.drivers d where d.id = p_driver;
  select min(pr.commission_pct) into promo from public.promotions pr
    where pr.audience = 'driver' and pr.kind = 'commission' and private.promo_window_ok(pr, cat);
  return least(pct, coalesce(promo, pct));
end $$;

-- ===== 5. Bonos para conductores =====
alter table public.wallet_transactions drop constraint wallet_transactions_kind_check;
alter table public.wallet_transactions add constraint wallet_transactions_kind_check
  check (kind in ('recarga','recarga_manual','comision','ajuste','bono'));

create table if not exists public.driver_promo_awards (
  id uuid primary key default gen_random_uuid(),
  promo_id uuid not null references public.promotions(id) on delete cascade,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  period_key text not null,
  amount int not null,
  created_at timestamptz not null default now(),
  unique (promo_id, driver_id, period_key));
alter table public.driver_promo_awards enable row level security;
create policy dpa_read on public.driver_promo_awards for select to authenticated
  using (driver_id = private.my_driver_id() or private.has_role(array['supervisor','admin']::public.app_role[]));

create or replace function private.give_bonus(p_promo public.promotions, p_driver uuid, p_key text, p_ride uuid) returns void
language plpgsql security definer set search_path to '' as $$
declare uid uuid;
begin
  if p_promo.max_uses is not null and p_promo.uses >= p_promo.max_uses then return; end if;
  insert into public.driver_promo_awards (promo_id, driver_id, period_key, amount)
    values (p_promo.id, p_driver, p_key, p_promo.bonus_amount) on conflict do nothing;
  if not found then return; end if;
  update public.promotions set uses = uses + 1 where id = p_promo.id;
  perform private.apply_wallet(p_driver, p_promo.bonus_amount, 'bono', p_ride, null, '🎁 ' || coalesce(p_promo.description, 'Bono CERQUITA'));
  select user_id into uid from public.drivers where id = p_driver;
  insert into public.notifications (user_id, title, body)
    values (uid, '🎁 ¡Ganaste un bono!', 'Te abonamos $' || p_promo.bonus_amount || ' a tu saldo: ' || coalesce(p_promo.description, 'Bono CERQUITA'));
end $$;

-- Bono de bienvenida: cuando la administración aprueba al conductor.
create or replace function private.driver_welcome_bonus() returns trigger
language plpgsql security definer set search_path to '' as $$
declare pr public.promotions;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    for pr in select * from public.promotions where audience = 'driver' and kind = 'welcome_bonus' loop
      if private.promo_window_ok(pr, new.category::text) then perform private.give_bonus(pr, new.id, 'once', null); end if;
    end loop;
  end if;
  return null;
end $$;
drop trigger if exists driver_welcome_bonus on public.drivers;
create trigger driver_welcome_bonus after update of status on public.drivers for each row execute function private.driver_welcome_bonus();

create or replace function private.period_key(p text) returns text
language sql stable set search_path to '' as $$
  select case p when 'day' then to_char(now() at time zone 'America/Bogota', 'YYYY-MM-DD')
                when 'week' then to_char(now() at time zone 'America/Bogota', 'IYYY-"S"IW')
                else to_char(now() at time zone 'America/Bogota', 'YYYY-MM') end
$$;

create or replace function private.period_start(p text) returns timestamptz
language sql stable set search_path to '' as $$
  select (date_trunc(case p when 'day' then 'day' when 'week' then 'week' else 'month' end, now() at time zone 'America/Bogota')) at time zone 'America/Bogota'
$$;

create or replace function private.trips_in_period(p_driver uuid, p text) returns int
language sql stable security definer set search_path to '' as $$
  select count(*)::int from public.rides where driver_id = p_driver and status = 'completed' and completed_at >= private.period_start(p)
$$;

-- Meta de viajes: se revisa cada vez que el conductor termina un viaje.
create or replace function private.check_trip_goals(p_driver uuid, p_ride uuid) returns void
language plpgsql security definer set search_path to '' as $$
declare pr public.promotions; cat text;
begin
  select category::text into cat from public.drivers where id = p_driver;
  for pr in select * from public.promotions where audience = 'driver' and kind = 'trip_goal' loop
    if private.promo_window_ok(pr, cat) and private.trips_in_period(p_driver, pr.goal_period) >= pr.goal_trips then
      perform private.give_bonus(pr, p_driver, private.period_key(pr.goal_period), p_ride);
    end if;
  end loop;
end $$;

-- Lo que ve el conductor en "Mis promociones".
create or replace function public.driver_promos() returns jsonb
language plpgsql stable security definer set search_path to '' as $$
declare did uuid := private.my_driver_id(); cat text; s public.settings; res jsonb := '[]'::jsonb; pr public.promotions; got boolean;
begin
  if did is null then raise exception 'No eres conductor'; end if;
  select category::text into cat from public.drivers where id = did;
  select * into s from public.settings where id = 1;
  for pr in select * from public.promotions where audience = 'driver' order by created_at desc loop
    if private.promo_window_ok(pr, cat) then
      got := exists (select 1 from public.driver_promo_awards a where a.promo_id = pr.id and a.driver_id = did
               and a.period_key = case pr.kind when 'trip_goal' then private.period_key(pr.goal_period) else 'once' end);
      if pr.kind = 'welcome_bonus' and not got then continue; end if;
      res := res || jsonb_build_object('kind', pr.kind, 'description', pr.description, 'bonus_amount', pr.bonus_amount,
        'goal_trips', pr.goal_trips, 'goal_period', pr.goal_period, 'commission_pct', pr.commission_pct, 'ends_at', pr.ends_at,
        'progress', case when pr.kind = 'trip_goal' then private.trips_in_period(did, pr.goal_period) end, 'done', got);
    end if;
  end loop;
  return jsonb_build_object('free', private.free_active(), 'free_until', s.free_until, 'free_message', s.free_message,
    'commission_pct', private.driver_pct(did), 'promos', res);
end $$;
grant execute on function public.driver_promos() to authenticated;

-- ===== 6. Ajustes a las funciones del viaje =====
create or replace function private.guard_drivers() returns trigger
language plpgsql set search_path to '' as $$
declare s public.settings;
begin
  if current_user = 'authenticated' then
    if (new.status is distinct from old.status or new.category is distinct from old.category
        or new.rating_avg is distinct from old.rating_avg or new.user_id is distinct from old.user_id
        or new.suspended_until is distinct from old.suspended_until or new.suspension_reason is distinct from old.suspension_reason)
       and not private.has_role(array['supervisor','admin']::public.app_role[]) then
      raise exception 'Solo la administración puede cambiar estado, categoría, calificación o suspensiones';
    end if;
    if new.status = 'approved' and old.status is distinct from 'approved' then
      raise exception 'Usa el botón Aprobar del panel: verifica los documentos y la placa.';
    end if;
    if new.submitted is distinct from old.submitted then raise exception 'Para enviar tu solicitud usa el botón «Enviar para revisión».'; end if;
    if new.balance is distinct from old.balance then raise exception 'El saldo solo cambia con recargas y comisiones'; end if;
    if new.online and not old.online then
      if new.suspended_until > now() then raise exception 'Tu cuenta de conductor está suspendida'; end if;
      select * into s from public.settings where id = 1;
      if new.balance < s.min_balance and not private.free_active() then raise exception 'Recarga tu saldo para conectarte (mínimo $%)', s.min_balance; end if;
    end if;
  end if;
  if new.online and new.status <> 'approved' then raise exception 'Tu cuenta aún no está aprobada'; end if;
  return new;
end $$;

create or replace function private.apply_wallet(p_driver uuid, p_amount integer, p_kind text, p_ride uuid, p_ref text, p_note text) returns integer
language plpgsql security definer set search_path to '' as $$
declare s public.settings; dr public.drivers;
begin
  insert into public.wallet_transactions (driver_id, amount, kind, ride_id, provider_ref, note) values (p_driver, p_amount, p_kind, p_ride, p_ref, p_note);
  update public.drivers set balance = balance + p_amount where id = p_driver returning * into dr;
  select * into s from public.settings where id = 1;
  if p_amount < 0 and dr.online and dr.balance < s.min_balance and not private.free_active() then
    update public.drivers set online = false where id = p_driver;
    insert into public.notifications (user_id, title, body)
    values (dr.user_id, 'Saldo bajo', 'Tu saldo es menor a $' || s.min_balance || '. Recarga para volver a conectarte.');
  end if;
  return dr.balance;
end $$;

create or replace function private.offer_before_insert() returns trigger
language plpgsql security definer set search_path to '' as $$
declare r public.rides; dr public.drivers; s public.settings; n int; dl public.driver_locations; km double precision; pct numeric;
begin
  select * into dr from public.drivers where id = new.driver_id;
  if dr.status <> 'approved' or not dr.online then raise exception 'Debes estar aprobado y conectado para ofertar'; end if;
  if dr.suspended_until > now() then raise exception 'Tu cuenta de conductor está suspendida'; end if;
  select * into r from public.rides where id = new.ride_id;
  if not found or r.status <> 'searching' or r.expires_at < now() then raise exception 'La solicitud ya no está disponible'; end if;
  if r.category <> dr.category then raise exception 'La solicitud es de otra categoría'; end if;
  if private.zone_blocks(dr.id, r.origin_lat, r.origin_lng, r.dest_lat, r.dest_lng) then raise exception 'Esta solicitud está en una de tus zonas bloqueadas'; end if;
  select * into s from public.settings where id = 1;
  if exists (select 1 from public.offers where ride_id = new.ride_id and driver_id = new.driver_id and status = 'pending' and expires_at > now()) then
    raise exception 'Ya tienes una oferta pendiente en esta solicitud. Espera la respuesta del pasajero.';
  end if;
  pct := private.driver_pct(new.driver_id);
  if pct > 0 and dr.balance < round(new.price * pct / 100) then
    raise exception 'Saldo insuficiente: recarga tu cuenta para tomar este viaje (necesitas al menos $%).', round(new.price * pct / 100);
  end if;
  select * into dl from public.driver_locations where driver_id = new.driver_id;
  if not found or dl.updated_at < now() - interval '5 minutes' then raise exception 'Activa tu ubicación (GPS) para poder ofertar'; end if;
  km := private.km(dl.lat, dl.lng, r.origin_lat, r.origin_lng);
  if km > s.search_radius_km then raise exception 'Estás muy lejos del pasajero (máximo % km)', s.search_radius_km; end if;
  new.eta_minutes := least(120, greatest(1, ceil(km * 1.3 / (case when dr.category = 'moto' then 30 else 24 end) * 60)));
  select count(*) into n from public.offers where ride_id = new.ride_id and status = 'pending' and expires_at > now();
  if n >= s.max_offers then raise exception 'Esta solicitud alcanzó el máximo de ofertas'; end if;
  if new.price < r.reference_fare * s.min_offer_pct / 100.0 or new.price > r.reference_fare * s.max_offer_pct / 100.0 then
    raise exception 'Tu oferta debe estar entre % y % COP', ceil(r.reference_fare * s.min_offer_pct / 100.0), floor(r.reference_fare * s.max_offer_pct / 100.0);
  end if;
  new.status := 'pending';
  new.expires_at := now() + make_interval(secs => s.offer_ttl_seconds);
  insert into public.notifications (user_id, title, body)
  values (r.passenger_id, '🚕 Nueva oferta: $' || new.price, dr.display_name || ' llega en ' || new.eta_minutes || ' min. Ábrela para aceptar o rechazar.');
  return new;
end $$;

create or replace function private.ride_before_insert() returns trigger
language plpgsql security definer set search_path to '' as $$
declare s public.settings; c public.service_categories; p public.profiles; straight numeric; d numeric; ev record; b record;
begin
  select * into p from public.profiles where id = new.passenger_id;
  if (p.suspended and p.suspended_until is null) or p.suspended_until = 'infinity'::timestamptz then raise exception 'Cuenta suspendida de forma indefinida'; end if;
  if p.suspended_until > now() then raise exception 'Cuenta suspendida hasta el %', to_char(p.suspended_until at time zone 'America/Bogota', 'DD/MM/YYYY HH12:MI AM'); end if;
  select * into s from public.settings where id = 1;
  select * into c from public.service_categories where code = new.category and active;
  if not found then raise exception 'Categoría no disponible'; end if;
  if not exists (select 1 from public.zones z where z.active and private.km(z.center_lat, z.center_lng, new.origin_lat, new.origin_lng) * 1000 <= z.radius_m) then
    raise exception 'Aún no operamos en tu zona de recogida';
  end if;
  straight := 2 * 6371 * asin(sqrt(power(sin(radians(new.dest_lat - new.origin_lat) / 2), 2)
       + cos(radians(new.origin_lat)) * cos(radians(new.dest_lat)) * power(sin(radians(new.dest_lng - new.origin_lng) / 2), 2)));
  if straight * 1.3 < 0.3 then raise exception 'El origen y el destino están demasiado cerca'; end if;
  d := case when new.route_km is not null and new.route_km between straight * 0.99 and straight * 3 then new.route_km else straight * 1.3 end;
  new.distance_km := round(d, 1);
  new.est_minutes := greatest(4, ceil(d / (case when new.category = 'moto' then 30 else 24 end) * 60));
  new.reference_fare := round(greatest(c.min_fare, s.base_fare * c.base_multiplier + new.distance_km * c.per_km) / 500) * 500;
  if new.offered_fare < new.reference_fare * s.min_offer_pct / 100.0 or new.offered_fare > new.reference_fare * s.max_offer_pct / 100.0 then
    raise exception 'Tu oferta debe estar entre % y % COP', ceil(new.reference_fare * s.min_offer_pct / 100.0), floor(new.reference_fare * s.max_offer_pct / 100.0);
  end if;
  new.promo_code := nullif(upper(trim(coalesce(new.promo_code, ''))), '');
  if new.promo_code is not null then
    select * into ev from private.promo_eval(new.promo_code, new.passenger_id, new.offered_fare, new.category::text);
    if ev.reason is not null then raise exception '%', ev.reason; end if;
  else
    -- sin código: se aplica sola la mejor promoción automática (día/hora o primer viaje)
    select * into b from private.best_auto_promo(new.passenger_id, new.offered_fare, new.category::text);
    new.promo_code := b.code;
  end if;
  new.status := 'searching'; new.driver_id := null; new.agreed_fare := null;
  new.expires_at := now() + interval '10 minutes';
  new.passenger_name := p.full_name;
  return new;
end $$;

create or replace function public.accept_offer(p_offer uuid) returns uuid
language plpgsql security definer set search_path to '' as $$
declare o public.offers; r public.rides; u uuid := (select auth.uid()); pct numeric; ev record; disc int := 0; pid uuid;
begin
  if u is null then raise exception 'No autenticado'; end if;
  select * into o from public.offers where id = p_offer for update;
  if not found then raise exception 'Oferta no encontrada'; end if;
  select * into r from public.rides where id = o.ride_id for update;
  if r.passenger_id <> u then raise exception 'No autorizado'; end if;
  if r.status <> 'searching' or r.expires_at < now() or o.status <> 'pending' or o.expires_at < now() then raise exception 'La oferta ya no está disponible'; end if;
  pct := private.driver_pct(o.driver_id);
  if r.promo_code is not null then
    perform 1 from public.promotions where code = r.promo_code for update;
    select * into ev from private.promo_eval(r.promo_code, u, o.price, r.category::text);
    if ev.reason is null then disc := ev.discount; pid := ev.promo_id; end if;
  end if;
  update public.rides set driver_id = o.driver_id, agreed_fare = o.price, status = 'accepted', accepted_at = now() where id = r.id;
  update public.offers set status = case when id = o.id then 'accepted'::public.offer_status else 'rejected'::public.offer_status end
    where ride_id = r.id and status = 'pending';
  insert into public.payments (ride_id, amount, commission_amount, method, discount_amount, promo_id)
    values (r.id, o.price, round(o.price * pct / 100), r.payment_method, disc, pid);
  if pid is not null then
    update public.promotions set uses = uses + 1 where id = pid;
    insert into public.promo_redemptions (promo_id, user_id, ride_id, discount) values (pid, u, r.id, disc);
  end if;
  insert into public.notifications (user_id, title, body)
    select d.user_id, '✅ ¡Te eligieron!', 'El pasajero aceptó tu oferta de $' || o.price || '. Ve a recogerlo: ' || r.origin_name from public.drivers d where d.id = o.driver_id;
  return r.id;
end $$;

create or replace function public.advance_ride(p_ride uuid) returns public.ride_status
language plpgsql security definer set search_path to '' as $$
declare r public.rides; did uuid := private.my_driver_id(); nxt public.ride_status; py public.payments;
begin
  if did is null then raise exception 'No eres conductor'; end if;
  select * into r from public.rides where id = p_ride for update;
  if not found or r.driver_id is distinct from did then raise exception 'Viaje no asignado a ti'; end if;
  nxt := case r.status
    when 'accepted' then 'arrived'::public.ride_status
    when 'arrived' then 'ongoing'::public.ride_status
    when 'ongoing' then 'completed'::public.ride_status end;
  if nxt is null then raise exception 'El viaje no puede avanzar desde el estado %', r.status; end if;
  update public.rides set status = nxt,
    arrived_at = case when nxt = 'arrived' then now() else arrived_at end,
    started_at = case when nxt = 'ongoing' then now() else started_at end,
    completed_at = case when nxt = 'completed' then now() else completed_at end
  where id = p_ride;
  if nxt = 'completed' then
    update public.payments set status = 'paid' where ride_id = p_ride returning * into py;
    if found and py.discount_amount - py.commission_amount <> 0 then
      perform private.apply_wallet(did, py.discount_amount - py.commission_amount, 'comision', p_ride, null,
        case when py.discount_amount > 0 then 'Comisión del viaje (CERQUITA asume el descuento)' else 'Comisión del viaje' end);
    end if;
    perform private.check_trip_goals(did, p_ride);
  end if;
  insert into public.notifications (user_id, title, body) values (r.passenger_id,
    case nxt when 'arrived' then '🚕 Tu conductor llegó' when 'ongoing' then '🚦 Tu viaje comenzó' else '🏁 Llegaste a tu destino' end,
    case nxt when 'arrived' then 'Tu conductor ya está en el punto de recogida.' when 'ongoing' then 'Buen viaje. Puedes seguirlo en el mapa.' else 'No olvides calificar a tu conductor.' end);
  return nxt;
end $$;

revoke all on function private.driver_pct(uuid), private.give_bonus(public.promotions, uuid, text, uuid),
  private.check_trip_goals(uuid, uuid), private.best_auto_promo(uuid, integer, text) from public, anon;
grant execute on function private.free_active() to authenticated;
