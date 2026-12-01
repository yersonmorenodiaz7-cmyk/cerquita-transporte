-- v15: Soporte dentro de la app (conversaciones con el equipo de CERQUITA)
create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_no bigint generated always as identity,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'pasajero',
  topic text not null default 'Otro',
  status text not null default 'open' check (status in ('open', 'pending_user', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  sender uuid references public.profiles(id),
  from_staff boolean not null default false,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists support_messages_ticket_idx on public.support_messages(ticket_id, created_at);
create index if not exists support_tickets_user_idx on public.support_tickets(user_id, updated_at desc);

alter table public.support_tickets enable row level security;
alter table public.support_messages enable row level security;

drop policy if exists support_tickets_read on public.support_tickets;
create policy support_tickets_read on public.support_tickets for select to authenticated
  using (user_id = (select auth.uid()) or private.has_role(array['operador','supervisor','admin']::public.app_role[]));
drop policy if exists support_messages_read on public.support_messages;
create policy support_messages_read on public.support_messages for select to authenticated
  using (private.has_role(array['operador','supervisor','admin']::public.app_role[])
         or exists (select 1 from public.support_tickets t where t.id = ticket_id and t.user_id = (select auth.uid())));

create or replace function public.support_open(p_topic text, p_body text)
returns uuid language plpgsql security definer set search_path to '' as $$
declare tid uuid; rl text := 'pasajero';
begin
  if (select auth.uid()) is null then raise exception 'Inicia sesión'; end if;
  if char_length(trim(coalesce(p_body, ''))) < 5 then raise exception 'Escribe tu mensaje (mínimo 5 letras)'; end if;
  if (select count(*) from public.support_tickets where user_id = (select auth.uid()) and status <> 'resolved') >= 3 then
    raise exception 'Ya tienes 3 conversaciones abiertas. Escribe en una de ellas.';
  end if;
  if exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'conductor') then rl := 'conductor'; end if;
  insert into public.support_tickets (user_id, role, topic)
  values ((select auth.uid()), rl, coalesce(nullif(left(trim(p_topic), 40), ''), 'Otro')) returning id into tid;
  insert into public.support_messages (ticket_id, sender, from_staff, body) values (tid, (select auth.uid()), false, left(trim(p_body), 1000));
  return tid;
end $$;

create or replace function public.support_send(p_ticket uuid, p_body text)
returns void language plpgsql security definer set search_path to '' as $$
declare t public.support_tickets; staff boolean;
begin
  if char_length(trim(coalesce(p_body, ''))) < 1 then raise exception 'Escribe tu mensaje'; end if;
  select * into t from public.support_tickets where id = p_ticket;
  if not found then raise exception 'Conversación no encontrada'; end if;
  staff := private.has_role(array['operador','supervisor','admin']::public.app_role[]);
  if t.user_id = (select auth.uid()) then
    staff := false;
  elsif not staff then
    raise exception 'No autorizado';
  end if;
  insert into public.support_messages (ticket_id, sender, from_staff, body) values (p_ticket, (select auth.uid()), staff, left(trim(p_body), 1000));
  update public.support_tickets set status = case when staff then 'pending_user' else 'open' end, updated_at = now() where id = p_ticket;
  if staff then
    insert into public.notifications (user_id, title, body) values (t.user_id, '💬 Soporte CERQUITA te respondió',
      left(trim(p_body), 150));
  end if;
end $$;

create or replace function public.admin_support_status(p_ticket uuid, p_status text)
returns void language plpgsql security definer set search_path to '' as $$
declare t public.support_tickets;
begin
  if not private.has_role(array['operador','supervisor','admin']::public.app_role[]) then raise exception 'No autorizado'; end if;
  if p_status not in ('open', 'pending_user', 'resolved') then raise exception 'Estado no válido'; end if;
  update public.support_tickets set status = p_status, updated_at = now() where id = p_ticket returning * into t;
  if not found then raise exception 'Conversación no encontrada'; end if;
  if p_status = 'resolved' then
    insert into public.notifications (user_id, title, body) values (t.user_id, '✅ Conversación de soporte cerrada',
      'Si necesitas algo más, escríbenos de nuevo desde Menú → Ayuda y soporte.');
  end if;
end $$;

revoke all on function public.support_open(text, text), public.support_send(uuid, text), public.admin_support_status(uuid, text) from public, anon;
grant execute on function public.support_open(text, text), public.support_send(uuid, text), public.admin_support_status(uuid, text) to authenticated;
