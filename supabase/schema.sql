-- DEVIL CHATS MVP schema
-- Run this entire file in Supabase Dashboard > SQL Editor.
-- Enable Anonymous Sign-Ins in Authentication > Providers > Anonymous.

create extension if not exists pgcrypto;

create table if not exists public.match_queue (
  user_id uuid primary key references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now()
);

create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active','ended')),
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  check (user_a <> user_b)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists messages_match_created_idx on public.messages(match_id, created_at);
create index if not exists queue_joined_idx on public.match_queue(joined_at);

alter table public.match_queue enable row level security;
alter table public.matches enable row level security;
alter table public.messages enable row level security;

-- Users can only read their own queue entry.
drop policy if exists "queue own read" on public.match_queue;
create policy "queue own read" on public.match_queue for select to authenticated
using (user_id = auth.uid());

-- Participants can read their matches.
drop policy if exists "participants read matches" on public.matches;
create policy "participants read matches" on public.matches for select to authenticated
using (auth.uid() = user_a or auth.uid() = user_b);

-- Only participants can read messages; inserts must be from the current user
-- and only into an active match they belong to.
drop policy if exists "participants read messages" on public.messages;
create policy "participants read messages" on public.messages for select to authenticated
using (exists (
  select 1 from public.matches m
  where m.id = match_id and m.status = 'active'
  and auth.uid() in (m.user_a, m.user_b)
));

drop policy if exists "participants send messages" on public.messages;
create policy "participants send messages" on public.messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and exists (
    select 1 from public.matches m
    where m.id = match_id and m.status = 'active'
    and auth.uid() in (m.user_a, m.user_b)
  )
);

-- Match a waiting user atomically. The advisory lock prevents two users
-- from taking the same queue entry simultaneously.
create or replace function public.find_stranger()
returns public.matches
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  partner uuid;
  new_match public.matches;
begin
  if me is null then raise exception 'Sign in required'; end if;

  perform pg_advisory_xact_lock(hashtext('devil-chats-match-queue'));

  -- Already have an active chat? Return it.
  select * into new_match from public.matches
  where status = 'active' and me in (user_a, user_b)
  order by created_at desc limit 1;
  if found then return new_match; end if;

  insert into public.match_queue(user_id) values (me)
  on conflict (user_id) do update set joined_at = now();

  select q.user_id into partner
  from public.match_queue q
  where q.user_id <> me
    and not exists (
      select 1 from public.matches m
      where m.status = 'active' and q.user_id in (m.user_a, m.user_b)
    )
  order by q.joined_at
  limit 1
  for update skip locked;

  if partner is null then return null; end if;

  delete from public.match_queue where user_id in (me, partner);
  insert into public.matches(user_a, user_b) values (me, partner)
  returning * into new_match;
  return new_match;
end;
$$;

create or replace function public.get_my_active_match()
returns public.matches
language plpgsql
security definer
set search_path = public
as $$
declare result public.matches;
begin
  select * into result from public.matches
  where status = 'active' and auth.uid() in (user_a, user_b)
  order by created_at desc limit 1;
  return result;
end;
$$;

create or replace function public.leave_match(p_match_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.matches
  set status = 'ended', ended_at = now()
  where id = p_match_id and status = 'active'
    and auth.uid() in (user_a, user_b);
  delete from public.match_queue where user_id = auth.uid();
end;
$$;

revoke all on function public.find_stranger() from public;
revoke all on function public.get_my_active_match() from public;
revoke all on function public.leave_match(uuid) from public;
grant execute on function public.find_stranger() to authenticated;
grant execute on function public.get_my_active_match() to authenticated;
grant execute on function public.leave_match(uuid) to authenticated;

grant select on public.matches to authenticated;
grant select, insert on public.messages to authenticated;
grant select on public.match_queue to authenticated;

-- Enable Realtime for messages in Supabase Dashboard > Database > Publications
-- Add public.messages to the supabase_realtime publication if it is not already there.


-- -----------------------------------------------------------------
-- PASSWORD-PROTECTED PRIVATE ROOMS
-- Share BOTH the room code and password with invited people.
-- Passwords are stored as bcrypt hashes, never as plain text.
-- -----------------------------------------------------------------

create table if not exists public.private_rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique,
  room_name text not null check (char_length(room_name) between 1 and 40),
  password_hash text not null,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  is_active boolean not null default true
);

create table if not exists public.private_room_members (
  room_id uuid not null references public.private_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.private_rooms(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists room_messages_room_created_idx on public.room_messages(room_id, created_at);

alter table public.private_rooms enable row level security;
alter table public.private_room_members enable row level security;
alter table public.room_messages enable row level security;

drop policy if exists "room members read room" on public.private_rooms;
create policy "room members read room" on public.private_rooms for select to authenticated
using (exists (
  select 1 from public.private_room_members mem
  where mem.room_id = id and mem.user_id = auth.uid()
));

drop policy if exists "members read own membership" on public.private_room_members;
create policy "members read own membership" on public.private_room_members for select to authenticated
using (user_id = auth.uid());

drop policy if exists "members read room messages" on public.room_messages;
create policy "members read room messages" on public.room_messages for select to authenticated
using (exists (
  select 1 from public.private_room_members mem
  where mem.room_id = room_id and mem.user_id = auth.uid()
));

drop policy if exists "members send room messages" on public.room_messages;
create policy "members send room messages" on public.room_messages for insert to authenticated
with check (
  sender_id = auth.uid()
  and exists (
    select 1 from public.private_room_members mem
    where mem.room_id = room_id and mem.user_id = auth.uid()
  )
);

create or replace function public.create_private_room(p_room_name text, p_password text)
returns table(room_id uuid, room_code text, room_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  me uuid := auth.uid();
  new_id uuid;
  new_code text;
  clean_name text := btrim(p_room_name);
begin
  if me is null then raise exception 'Sign in required'; end if;
  if clean_name is null or char_length(clean_name) < 1 or char_length(clean_name) > 40 then
    raise exception 'Room name must be 1 to 40 characters';
  end if;
  if p_password is null or char_length(p_password) < 4 or char_length(p_password) > 72 then
    raise exception 'Password must be 4 to 72 characters';
  end if;

  new_code := upper(substr(encode(gen_random_bytes(6), 'hex'), 1, 8));
  insert into public.private_rooms(room_code, room_name, password_hash, created_by)
  values (new_code, clean_name, crypt(p_password, gen_salt('bf')))
  returning id into new_id;

  insert into public.private_room_members(room_id, user_id) values (new_id, me);
  return query select new_id, new_code, clean_name;
end;
$$;

create or replace function public.join_private_room(p_room_code text, p_password text)
returns table(room_id uuid, room_code text, room_name text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  me uuid := auth.uid();
  r public.private_rooms;
begin
  if me is null then raise exception 'Sign in required'; end if;
  if p_room_code is null or p_password is null then raise exception 'Room code and password required'; end if;

  select * into r
  from public.private_rooms pr
  where pr.room_code = upper(btrim(p_room_code)) and pr.is_active = true;

  if not found or r.password_hash <> crypt(p_password, r.password_hash) then
    raise exception 'Room code or password is incorrect';
  end if;

  insert into public.private_room_members(room_id, user_id)
  values (r.id, me) on conflict do nothing;

  return query select r.id, r.room_code, r.room_name;
end;
$$;

revoke all on function public.create_private_room(text, text) from public;
revoke all on function public.join_private_room(text, text) from public;
grant execute on function public.create_private_room(text, text) to authenticated;
grant execute on function public.join_private_room(text, text) to authenticated;

grant select on public.private_rooms to authenticated;
grant select on public.private_room_members to authenticated;
grant select, insert on public.room_messages to authenticated;

-- Enable realtime for room messages as well:
-- Supabase Dashboard > Database > Publications > supabase_realtime
-- Add public.room_messages (in addition to public.messages).


-- -----------------------------------------------------------------
-- ANONYMOUS ONLINE / LAST ACTIVE PRESENCE
-- Client sends a heartbeat every 30 seconds. Treat last_seen within
-- 90 seconds as online. Stale records are shown as "x min/hr/days ago".
-- -----------------------------------------------------------------

create table if not exists public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  anon_name text not null,
  last_seen timestamptz not null default now()
);

create index if not exists user_presence_last_seen_idx
  on public.user_presence(last_seen desc);

alter table public.user_presence enable row level security;

drop policy if exists "users can view anonymous presence" on public.user_presence;
create policy "users can view anonymous presence"
on public.user_presence for select to authenticated
using (true);

drop policy if exists "users can insert own presence" on public.user_presence;
create policy "users can insert own presence"
on public.user_presence for insert to authenticated
with check (user_id = auth.uid());

drop policy if exists "users can update own presence" on public.user_presence;
create policy "users can update own presence"
on public.user_presence for update to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

grant select, insert, update on public.user_presence to authenticated;

-- -----------------------------------------------------------------
-- VOICE MESSAGES + LIVE 1:1 VOICE CALL SIGNALING
-- Voice files are stored in a private Storage bucket. The app places
-- a __VOICE__:<storage-path> marker in the existing message body.
-- Live calls use WebRTC; voice_signals only exchanges call metadata.
-- -----------------------------------------------------------------

-- Let room members see the member list so a caller can find another
-- participant. Members still cannot enumerate rooms they have not joined.
create or replace function public.is_private_room_member(p_room_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.private_room_members mem
    where mem.room_id = p_room_id and mem.user_id = p_user_id
  );
$$;
revoke all on function public.is_private_room_member(uuid, uuid) from public;
grant execute on function public.is_private_room_member(uuid, uuid) to authenticated;

drop policy if exists "members read own membership" on public.private_room_members;
drop policy if exists "room members can see fellow members" on public.private_room_members;
create policy "room members can see fellow members" on public.private_room_members
for select to authenticated
using (public.is_private_room_member(room_id, auth.uid()));

grant select on public.private_room_members to authenticated;

create table if not exists public.voice_signals (
  id uuid primary key default gen_random_uuid(),
  chat_key text not null check (chat_key ~ '^(match|room):[0-9a-fA-F-]{36}$'),
  sender_id uuid not null references auth.users(id) on delete cascade,
  target_id uuid not null references auth.users(id) on delete cascade,
  signal_type text not null check (signal_type in ('offer','answer','ice','hangup')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (sender_id <> target_id)
);

create index if not exists voice_signals_target_created_idx
  on public.voice_signals(target_id, created_at desc);
alter table public.voice_signals enable row level security;

drop policy if exists "chat participants receive voice signals" on public.voice_signals;
create policy "chat participants receive voice signals" on public.voice_signals
for select to authenticated
using (
  target_id = auth.uid() and (
    (split_part(chat_key, ':', 1) = 'match' and exists (
      select 1 from public.matches m
      where m.id = split_part(chat_key, ':', 2)::uuid
        and m.status = 'active' and auth.uid() in (m.user_a, m.user_b)
    )) or
    (split_part(chat_key, ':', 1) = 'room' and exists (
      select 1 where public.is_private_room_member(split_part(chat_key, ':', 2)::uuid, auth.uid())
    ))
  )
);

drop policy if exists "chat participants send voice signals" on public.voice_signals;
create policy "chat participants send voice signals" on public.voice_signals
for insert to authenticated
with check (
  sender_id = auth.uid() and (
    (split_part(chat_key, ':', 1) = 'match' and exists (
      select 1 from public.matches m
      where m.id = split_part(chat_key, ':', 2)::uuid
        and m.status = 'active' and auth.uid() in (m.user_a, m.user_b)
        and target_id in (m.user_a, m.user_b)
    )) or
    (split_part(chat_key, ':', 1) = 'room' and exists (
      select 1 where public.is_private_room_member(split_part(chat_key, ':', 2)::uuid, auth.uid())
        and public.is_private_room_member(split_part(chat_key, ':', 2)::uuid, target_id)
    ))
  )
);

grant select, insert on public.voice_signals to authenticated;

-- Private bucket. Storage RLS permits only participants in the matching
-- active stranger chat or private room to upload/read its audio files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice-messages', 'voice-messages', false, 8388608, array['audio/webm','audio/ogg','audio/mp4','audio/mpeg'])
on conflict (id) do update set public = false, file_size_limit = 8388608;

drop policy if exists "chat members upload voice messages" on storage.objects;
create policy "chat members upload voice messages" on storage.objects
for insert to authenticated
with check (
  bucket_id = 'voice-messages' and (
    exists (select 1 from public.matches m
      where m.id = (storage.foldername(name))[1]::uuid and m.status = 'active'
        and auth.uid() in (m.user_a, m.user_b)) or
    public.is_private_room_member((storage.foldername(name))[1]::uuid, auth.uid())
  )
);

drop policy if exists "chat members read voice messages" on storage.objects;
create policy "chat members read voice messages" on storage.objects
for select to authenticated
using (
  bucket_id = 'voice-messages' and (
    exists (select 1 from public.matches m
      where m.id = (storage.foldername(name))[1]::uuid and m.status = 'active'
        and auth.uid() in (m.user_a, m.user_b)) or
    public.is_private_room_member((storage.foldername(name))[1]::uuid, auth.uid())
  )
);

-- Realtime is required for WebRTC signaling. Add table only if missing.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'voice_signals'
  ) then
    alter publication supabase_realtime add table public.voice_signals;
  end if;
exception when undefined_object then
  raise notice 'Create the supabase_realtime publication, then add public.voice_signals.';
end $$;
