-- v18: calendario de claves (fecha de vencimiento) para avisar en el panel
create table if not exists public.api_keys (
  key_name text primary key,
  label text not null,
  expires_on date,
  updated_at timestamptz not null default now()
);
alter table public.api_keys enable row level security;
drop policy if exists api_keys_staff_read on public.api_keys;
create policy api_keys_staff_read on public.api_keys for select to authenticated
  using (private.has_role(array['operador','supervisor','admin','programador']::public.app_role[]));

insert into public.api_keys (key_name, label, expires_on) values
  ('GITHUB_TOKEN', 'GitHub (guardar correcciones)', date '2027-03-02'),
  ('ANTHROPIC_API_KEY', 'Claude (IA)', null),
  ('OPENAI_API_KEY', 'ChatGPT (IA)', null),
  ('GMAIL_APP_PASSWORD', 'Gmail (avisos por correo)', null)
on conflict (key_name) do nothing;

create or replace function public.admin_key_set_expiry(p_key text, p_date date)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if public.my_staff_level() < 2 then raise exception 'No autorizado'; end if;
  update public.api_keys set expires_on = p_date, updated_at = now() where key_name = p_key;
end $$;
revoke all on function public.admin_key_set_expiry(text, date) from public, anon;
grant execute on function public.admin_key_set_expiry(text, date) to authenticated;
