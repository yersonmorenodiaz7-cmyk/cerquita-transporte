-- v13: promociones de viajes visibles en Cerquita Domicilios (solo lectura)
alter table public.promotions add column if not exists show_domicilios boolean not null default false;

create or replace function public.trip_promos_public()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', p.code, 'description', p.description,
           'discount_type', p.discount_type, 'value', p.value,
           'max_discount', p.max_discount, 'min_fare', p.min_fare,
           'ends_at', p.ends_at)), '[]'::jsonb)
  from public.promotions p
  where p.active and p.show_domicilios and p.kind = 'code'
    and coalesce(p.audience, 'passenger') = 'passenger'
    and p.code is not null
    and (p.starts_at is null or p.starts_at <= now())
    and (p.ends_at is null or p.ends_at > now())
    and (p.max_uses is null or p.uses < p.max_uses);
$$;
revoke all on function public.trip_promos_public() from public, anon, authenticated;
grant execute on function public.trip_promos_public() to service_role;
