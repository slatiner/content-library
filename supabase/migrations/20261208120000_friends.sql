-- Friends (#34, #35). Two members connect through a friend link with mutual
-- approval; once both sides agree there is a `friendships` row, and
-- shared_entries() (visibility migration) already lets friends read each other's
-- friends-level entries, never notes.
--
--   * Every member has one reusable friend link (a secret token). Opening it
--     sends the owner a request; nothing is shared until the owner accepts.
--     Resetting the link makes the old one stop working. Pending requests stay.
--   * A request from someone who already got a request from you completes the
--     friendship straight away (both sides asked).
--   * No search for users: you can only reach someone whose link you were given.
--
-- Both new tables are closed to the page's keys; everything goes through the
-- functions below. Names come from the sign-in profile, never emails.

create table public.friend_links (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  token      text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);
alter table public.friend_links enable row level security;

create table public.friend_requests (
  from_user  uuid not null references auth.users (id) on delete cascade,
  to_user    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (from_user, to_user),
  check (from_user <> to_user)
);
alter table public.friend_requests enable row level security;

create function public.display_name(p_user uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', '')
  from auth.users u where u.id = p_user;
$$;

create function public.avatar_of(p_user uuid) returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture', '')
  from auth.users u where u.id = p_user;
$$;

-- The caller's friend link token, created on first use.
create function public.my_friend_link() returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  t text;
begin
  if not public.is_member() then
    raise exception 'Only members have friend links.' using errcode = '42501';
  end if;
  insert into public.friend_links (user_id) values (uid) on conflict (user_id) do nothing;
  select token into t from public.friend_links where user_id = uid;
  return t;
end;
$$;

-- A new token; the old link stops working.
create function public.reset_friend_link() returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  t text := replace(gen_random_uuid()::text, '-', '');
begin
  if not public.is_member() then
    raise exception 'Only members have friend links.' using errcode = '42501';
  end if;
  insert into public.friend_links (user_id, token) values (uid, t)
    on conflict (user_id) do update set token = excluded.token, created_at = now();
  return t;
end;
$$;

-- Who a friend link belongs to, so the app can ask "send a request to Ada?".
-- No row for an unknown or reset link. state: 'self' | 'friends' | 'pending'
-- (you already asked) | 'new'.
create function public.friend_link_owner(p_token text)
returns table (name text, state text)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  owner uuid;
begin
  if not public.is_member() then
    raise exception 'Only members can add friends.' using errcode = '42501';
  end if;
  select user_id into owner from public.friend_links where token = p_token;
  if owner is null then return; end if;
  name := public.display_name(owner);
  state := case
    when owner = uid then 'self'
    when public.are_friends(owner, uid) then 'friends'
    when exists (select 1 from public.friend_requests where from_user = uid and to_user = owner) then 'pending'
    else 'new' end;
  return next;
end;
$$;

-- Ask the link's owner to be friends. Returns 'requested', or 'friends' when
-- you already were, or when they had already asked you (so now you both agreed).
create function public.request_friend(p_token text) returns text
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  owner uuid;
begin
  if not public.is_member() then
    raise exception 'Only members can add friends.' using errcode = '42501';
  end if;
  select user_id into owner from public.friend_links where token = p_token;
  if owner is null then
    raise exception 'That friend link doesn''t work any more. Ask for a new one.' using errcode = 'P0001';
  end if;
  if owner = uid then
    raise exception 'That''s your own friend link.' using errcode = 'P0001';
  end if;
  if public.are_friends(owner, uid) then
    return 'friends';
  end if;
  if exists (select 1 from public.friend_requests where from_user = owner and to_user = uid) then
    insert into public.friendships (user_a, user_b) values (least(owner, uid), greatest(owner, uid))
      on conflict do nothing;
    delete from public.friend_requests
      where (from_user = owner and to_user = uid) or (from_user = uid and to_user = owner);
    return 'friends';
  end if;
  insert into public.friend_requests (from_user, to_user) values (uid, owner) on conflict do nothing;
  return 'requested';
end;
$$;

-- Requests waiting for the caller's answer, oldest first.
create function public.friend_requests_in()
returns table (user_id uuid, name text, avatar_url text, created_at timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select r.from_user, public.display_name(r.from_user), public.avatar_of(r.from_user), r.created_at
  from public.friend_requests r
  where r.to_user = (select auth.uid()) and public.is_member()
  order by r.created_at;
$$;

create function public.respond_friend_request(p_from uuid, p_accept boolean) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if not public.is_member() then
    raise exception 'Only members can add friends.' using errcode = '42501';
  end if;
  delete from public.friend_requests where from_user = p_from and to_user = uid;
  if not found then
    raise exception 'That request is no longer there.' using errcode = 'P0001';
  end if;
  if p_accept then
    insert into public.friendships (user_a, user_b) values (least(p_from, uid), greatest(p_from, uid))
      on conflict do nothing;
  end if;
end;
$$;

create function public.my_friends()
returns table (user_id uuid, name text, avatar_url text, since timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select o.id, public.display_name(o.id), public.avatar_of(o.id), f.created_at
  from public.friendships f
  cross join lateral (select case when f.user_a = (select auth.uid()) then f.user_b else f.user_a end as id) o
  where public.is_member() and (select auth.uid()) in (f.user_a, f.user_b)
  order by 2, 1;
$$;

-- Ends the friendship and drops any pending request either way. They lose
-- friends-level access to your entries immediately.
create function public.remove_friend(p_user uuid) returns void
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if not public.is_member() then
    raise exception 'Only members can manage friends.' using errcode = '42501';
  end if;
  delete from public.friendships where user_a = least(uid, p_user) and user_b = greatest(uid, p_user);
  delete from public.friend_requests
    where (from_user = uid and to_user = p_user) or (from_user = p_user and to_user = uid);
end;
$$;

revoke all on public.friend_links, public.friend_requests from anon, authenticated;

revoke execute on function public.display_name(uuid), public.avatar_of(uuid),
  public.my_friend_link(), public.reset_friend_link(), public.friend_link_owner(text),
  public.request_friend(text), public.friend_requests_in(),
  public.respond_friend_request(uuid, boolean), public.my_friends(), public.remove_friend(uuid)
  from public, anon, authenticated;
grant execute on function public.my_friend_link(), public.reset_friend_link(), public.friend_link_owner(text),
  public.request_friend(text), public.friend_requests_in(),
  public.respond_friend_request(uuid, boolean), public.my_friends(), public.remove_friend(uuid)
  to authenticated;
