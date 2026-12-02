-- v19: correo asociado y notas por clave (editables desde el panel)
alter table public.api_keys add column if not exists email text, add column if not exists notes text;

create or replace function public.admin_key_save(p_key text, p_email text, p_notes text, p_date date default null)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if public.my_staff_level() < 2 then raise exception 'No autorizado'; end if;
  update public.api_keys set email = nullif(trim(p_email), ''), notes = nullif(trim(p_notes), ''),
    expires_on = coalesce(p_date, expires_on), updated_at = now() where key_name = p_key;
end $$;
revoke all on function public.admin_key_save(text, text, text, date) from public, anon;
grant execute on function public.admin_key_save(text, text, text, date) to authenticated;

insert into public.api_keys (key_name, label) values ('_notas', 'Notas generales') on conflict (key_name) do nothing;
-- (los textos iniciales de las notas se cargaron directamente en la base de datos)
