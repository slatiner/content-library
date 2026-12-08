-- Authorization tests (#31): one user cannot read or change another's data, a
-- new account can't do anything until it redeems an invite (#28), and signed-out
-- visitors reach only the keep-alive row and share links. Visibility (#20):
-- others read entries only through shared_entries / shared_by_link, never notes.
-- Account deletion and the monthly cleanup of unredeemed accounts (#29). Creates throwaway users,
-- so it runs against the local database only:
--   supabase start, then: supabase test db supabase/tests/database
-- Rolls back at the end.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(130);

-- ---- Every table, including future ones ----

select is(
  (select array_agg(relname::text order by relname) from pg_class
    where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') and not relrowsecurity),
  null, 'row-level security is on for every public table');

select is(
  (select array_agg(table_name || ':' || privilege_type order by 1) from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'anon'),
  array['keepalive:SELECT']::text[], 'signed-out visitors can only read keepalive');

select is(
  (select array_agg(table_name || ':' || privilege_type order by 1) from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'authenticated'
      and privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')),
  null, 'signed-in users have no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN');

select is(
  (select array_agg(table_name || ':' || privilege_type order by 1) from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'authenticated' and table_name in ('members', 'invites')
      and privilege_type <> 'SELECT'),
  null, 'members and invites are written only through the invite functions');

select is(
  (select array_agg(privilege_type::text order by privilege_type::text) from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'authenticated' and table_name = 'access_requests'),
  array['DELETE', 'SELECT'], 'access requests are written only through request_access');

select is(
  (select array_agg(p.proname::text order by 1) from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('anon', p.oid, 'execute')),
  array['shared_by_link'], 'signed-out visitors can call only shared_by_link (trigger functions aside)');

select is(
  (select array_agg(a.attname::text order by 1) from pg_attribute a
    where a.attrelid = 'public.shared_entry'::regclass and a.attname in ('insights', 'user_id', 'visibility')),
  null, 'what others see of an entry has no notes, owner id or level');

select is(
  (select count(*)::int from pg_attribute a
    where a.attrelid = 'public.shared_entry'::regclass and a.attname = 'musicbrainz_id'),
  1, 'what others see of an entry includes the MusicBrainz id (#30)');

-- ---- Fixtures: an admin (a), a member (b), a newcomer without an invite (c) ----

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@test', '{"full_name": "Ada Admin"}'),
  ('00000000-0000-0000-0000-00000000000b', 'member@test', '{}'),
  ('00000000-0000-0000-0000-00000000000c', 'newcomer@test', '{}');
-- a shares by default; b keeps the private default.
insert into public.members (user_id, is_admin, default_visibility) values
  ('00000000-0000-0000-0000-00000000000a', true, 'public'),
  ('00000000-0000-0000-0000-00000000000b', false, 'private');
insert into public.entries (user_id, id, medium, title, visibility) values
  ('00000000-0000-0000-0000-00000000000a', 'a_private', 'film', 'A private', 'private'),
  ('00000000-0000-0000-0000-00000000000a', 'a_public',  'book', 'A public',  'public'),
  ('00000000-0000-0000-0000-00000000000a', 'a_default', 'book', 'A default', null),
  ('00000000-0000-0000-0000-00000000000a', 'a_friends', 'film', 'A friends', 'friends'),
  ('00000000-0000-0000-0000-00000000000b', 'b_1',       'film', 'B one',     null),
  -- A newcomer's row can only exist through the service key or an old membership.
  ('00000000-0000-0000-0000-00000000000c', 'c_1',       'film', 'C one',     'private');
-- A wish (#47): a's default is public, but wishes are never shared. The set_eq
-- checks below would list it otherwise.
insert into public.entries (user_id, id, medium, title, status) values
  ('00000000-0000-0000-0000-00000000000a', 'a_wish', 'film', 'A wish', 'wishlist');

create function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- ---- A member against another member's entries ----

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');

select results_eq('select id from public.entries order by id', array['b_1'],
  'a member sees only their own entries');
select is((select count(*)::int from public.entries where user_id <> '00000000-0000-0000-0000-00000000000b'), 0,
  'the entries table stays owner-only, even for public entries');
select is_empty($$ update public.entries set title = 'x' where user_id = '00000000-0000-0000-0000-00000000000a' returning 1 $$,
  'a member cannot change another user''s entries');
select is_empty($$ delete from public.entries where user_id = '00000000-0000-0000-0000-00000000000a' returning 1 $$,
  'a member cannot delete another user''s entries');
select throws_ok($$ insert into public.entries (user_id, id, medium, title) values ('00000000-0000-0000-0000-00000000000a', 'planted', 'film', 'x') $$,
  '42501', null, 'a member cannot add an entry to another user''s library');
select throws_ok($$ update public.entries set user_id = '00000000-0000-0000-0000-00000000000a' where id = 'b_1' $$,
  '42501', null, 'a member cannot hand their entry to another user');
select lives_ok($$ insert into public.entries (id, medium, title) values ('b_2', 'film', 'B two') $$,
  'a member can add an entry (user_id filled in)');
select lives_ok($$ update public.entries set rating = 4 where id = 'b_2' $$, 'a member can edit their entry');
select lives_ok($$ delete from public.entries where id = 'b_2' $$, 'a member can delete their entry');
select throws_ok('truncate public.entries', '42501', null, 'a member cannot truncate entries');

-- ---- Members and invites, as a non-admin member ----

select results_eq('select user_id::text from public.members', array['00000000-0000-0000-0000-00000000000b'],
  'a member sees only their own membership');
select throws_ok($$ update public.members set is_admin = true $$, '42501', null, 'a member cannot make themselves admin');
select throws_ok($$ insert into public.invites (code) values ('AAAA-BBBB-CCCC') $$, '42501', null,
  'a member cannot write an invite directly');
select throws_ok('select public.create_invite()', '42501', null, 'a non-admin cannot create invites');
select is_empty('select 1 from public.invites', 'a non-admin cannot see invites');


-- ---- Visibility: members reading each other (#20) ----

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public', 'a_default'], 'a member sees another''s public entries, including ones following a public default');
reset role;
insert into public.friendships (user_a, user_b) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');
set local role authenticated;
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public', 'a_default', 'a_friends'], 'a friend also sees friends-level entries, never private ones');
reset role;
delete from public.friendships;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select is_empty($$ select 1 from public.shared_entries('00000000-0000-0000-0000-00000000000b') $$,
  'a private default hides the whole library');
select lives_ok($$ update public.members set default_visibility = 'private' $$, 'a member can change their library default');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public'], '... and entries following it go private; explicit public ones stay');
select is_empty($$ update public.members set default_visibility = 'public' where user_id = '00000000-0000-0000-0000-00000000000a' returning 1 $$,
  'a member cannot change another''s library default');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update public.members set default_visibility = 'public';

-- ---- Share links ----

select set_config('t.lib', public.get_share_link(), true);
select set_config('t.one', public.get_share_link('a_private'), true);
select set_config('t.wish', public.get_share_link('a_wish'), true);
select is(public.get_share_link(), current_setting('t.lib'), 'asking again returns the same library link');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select is_empty('select 1 from public.share_links', 'a member cannot see another''s share links');
select throws_ok($$ insert into public.share_links (user_id) values ('00000000-0000-0000-0000-00000000000a') $$, '42501', null,
  'a member cannot create a link for another''s library');
select throws_ok($$ select public.get_share_link('a_private') $$, '23503', null,
  'a member cannot create a link for another''s entry');

-- ---- A newcomer who hasn't redeemed an invite ----

select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select ok(not public.is_member(), 'a newcomer is not a member');
select is_empty('select 1 from public.entries', 'a newcomer sees no entries, not even their own');
select throws_ok($$ insert into public.entries (id, medium, title) values ('c_2', 'film', 'x') $$, '42501', null,
  'a newcomer cannot add entries');
select is_empty($$ update public.entries set title = 'x' returning 1 $$, 'a newcomer cannot change entries');
select throws_ok($$ insert into public.members (user_id) values ('00000000-0000-0000-0000-00000000000c') $$, '42501', null,
  'a newcomer cannot add themselves to members');
select is_empty($$ select 1 from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  'a newcomer cannot read members'' shared entries');
select throws_ok('select public.get_share_link()', '42501', null, 'a newcomer cannot create share links');

-- ---- Asking for a code: the newcomer requests, the admin sees it ----

select lives_ok($$ select public.request_access('Ada shared a film with me') $$, 'a newcomer can ask for a code');
select lives_ok($$ select public.request_access('  Second try  ') $$, 'asking again is allowed');
select results_eq($$ select email || '|' || message from public.access_requests $$, array['newcomer@test|Second try'],
  'one request per account: the email comes from sign-in and the new message replaces the old');
select throws_like($$ select public.request_access(repeat('x', 501)) $$, '%500%', 'a message over 500 characters is refused');
select throws_ok($$ insert into public.access_requests (user_id, email) values ('00000000-0000-0000-0000-00000000000c', 'x') $$,
  '42501', null, 'a request cannot be written directly');
select is_empty($$ delete from public.access_requests returning 1 $$, 'a requester cannot dismiss requests');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select throws_like($$ select public.request_access('x') $$, '%already have access%', 'a member cannot ask for a code');
select is_empty('select 1 from public.access_requests', 'a non-admin cannot see others'' requests');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select results_eq('select user_id::text from public.access_requests', array['00000000-0000-0000-0000-00000000000c'],
  'the admin sees requests');
reset role;
set local role anon;
select throws_ok($$ select public.request_access('x') $$, '42501', null, 'signed out: cannot ask for a code');
select throws_ok('select 1 from public.access_requests', '42501', null, 'signed out: requests are refused');
reset role;
set local role authenticated;

-- ---- Invites: the admin creates, the newcomer redeems ----

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select set_config('t.code', (public.create_invite()).code, true);
select set_config('t.old', (public.create_invite()).code, true);
select is((select count(*)::int from public.invites), 2, 'the admin sees their invites');
reset role;
update public.invites set expires_at = now() - interval '1 day' where code = current_setting('t.old');
set local role authenticated;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select throws_like($$ select public.redeem_invite('0000-0000-0000') $$, '%isn''t valid%', 'a wrong code is rejected');
select throws_like($$ select public.redeem_invite(current_setting('t.old')) $$, '%expired%', 'an expired code is rejected');
select lives_ok($$ select public.redeem_invite(lower(replace(current_setting('t.code'), '-', ''))) $$,
  'a valid code works in lower case without dashes');
select ok(public.is_member() and not public.is_admin(), 'redeeming makes a member, not an admin');
select is_empty('select 1 from public.access_requests', 'redeeming clears the account''s request');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select is_empty('select 1 from public.access_requests', '... for the admin too');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select results_eq('select id from public.entries', array['c_1'], 'a new member sees only their own entries');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select lives_ok($$ select public.redeem_invite(current_setting('t.old')) $$,
  'redeeming as an existing member is a no-op');
reset role;
select is((select used_at from public.invites where code = current_setting('t.old')), null,
  '... and does not use up the code');
set local role authenticated;

-- ---- Signed out ----

reset role;
set local role anon;
select throws_ok('select 1 from public.entries', '42501', null, 'signed out: entries are refused');
select throws_ok('select 1 from public.members', '42501', null, 'signed out: members are refused');
select throws_ok('select 1 from public.invites', '42501', null, 'signed out: invites are refused');
select throws_ok($$ select public.redeem_invite('x') $$, '42501', null, 'signed out: cannot redeem');
select is((select count(*)::int from public.keepalive), 1, 'signed out: the keep-alive row is readable');
select throws_ok('select 1 from public.share_links', '42501', null, 'signed out: share links cannot be listed');
select set_eq($$ select (entry).id from public.shared_by_link(current_setting('t.lib')) $$,
  array['a_public', 'a_default'], 'signed out: a library link shows only public entries');
select is((select distinct owner_name from public.shared_by_link(current_setting('t.lib'))), 'Ada Admin',
  'signed out: a link shows the sharer''s name');
select set_eq($$ select (entry).id from public.shared_by_link(current_setting('t.one')) $$,
  array['a_private'], 'signed out: an entry link shows that entry, whatever its level');
select is_empty($$ select 1 from public.shared_by_link('00000000000000000000000000000000') $$,
  'signed out: an unknown token shows nothing');
select is_empty($$ select 1 from public.shared_by_link(current_setting('t.wish')) $$,
  'signed out: a link to a wish shows nothing');
reset role;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select lives_ok($$ delete from public.share_links where token = current_setting('t.lib') $$, 'the owner can revoke a link');
reset role;
set local role anon;
select is_empty($$ select 1 from public.shared_by_link(current_setting('t.lib')) $$, 'signed out: a revoked link shows nothing');
select throws_ok('insert into public.keepalive (id) values (2)', '42501', null, 'signed out: keepalive is read-only');
reset role;

-- ---- Wishlist (#47) ----

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select throws_ok($$ update public.entries set rating = 4 where id = 'a_wish' $$, '23514', null,
  'a wish cannot have a rating');
select throws_ok($$ update public.entries set visibility = 'public' where id = 'a_wish' $$, '23514', null,
  'a wish cannot be shared');
select throws_ok($$ update public.entries set status = 'maybe' where id = 'a_wish' $$, '23514', null,
  'status is consumed or wishlist');
select lives_ok($$ update public.entries set status = 'consumed', rating = 4, date_consumed = '2026-10-19' where id = 'a_wish' $$,
  'a wish moves to consumed in place, with a rating and date');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select ok('a_wish' in (select id from public.shared_entries('00000000-0000-0000-0000-00000000000a')),
  '... and then follows the library default like any entry');
reset role;

-- ---- Assistant daily limit (#25) ----

insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000f', 'noinvite@test');
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select is(public.claim_assistant_request(), 49, 'a member''s first assistant request of the day leaves 49');
reset role;
-- b used 49 yesterday and 49 today.
update public.assistant_usage set count = 49 where user_id = '00000000-0000-0000-0000-00000000000b';
insert into public.assistant_usage values ('00000000-0000-0000-0000-00000000000b', (now() at time zone 'utc')::date - 1, 49);
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select is(public.claim_assistant_request(), 0, 'the 50th request is allowed');
select throws_ok('select public.claim_assistant_request()', 'P0001', 'daily_limit', 'the 51st request is refused');
select throws_ok('select 1 from public.assistant_usage', '42501', null, 'usage counts are not readable directly');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000f');
select throws_ok('select public.claim_assistant_request()', '42501', null, 'a newcomer without an invite cannot use the assistant');
reset role;
select is((select array_agg(count) from public.assistant_usage where user_id = '00000000-0000-0000-0000-00000000000b'),
  array[50], 'only today''s count is kept');

-- ---- Friends (#34, #35) ----

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select is(length(public.my_friend_link()), 32, 'a member gets a friend link');
reset role;
create temp table tok as select token from public.friend_links where user_id = '00000000-0000-0000-0000-00000000000a';
grant select on tok to authenticated;
set local role authenticated;
select is(public.my_friend_link(), (select token from tok), 'the friend link stays the same between calls');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select throws_ok('select public.my_friend_link()', '42501', null, 'a newcomer without an invite has no friend link');
select throws_ok($$ select public.request_friend((select token from tok)) $$, '42501', null, 'a newcomer cannot send a friend request');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select results_eq($$ select name, state from public.friend_link_owner((select token from tok)) $$,
  $$ values ('Ada Admin'::text, 'new'::text) $$, 'opening a link shows whose it is');
select is_empty($$ select 1 from public.friend_link_owner('nope') $$, 'an unknown link shows nobody');
select throws_ok($$ select public.request_friend('nope') $$, 'P0001', null, 'an unknown link cannot be used');
select is(public.request_friend((select token from tok)), 'requested', 'a member can ask to be friends');
select is(public.request_friend((select token from tok)), 'requested', 'asking twice is harmless');
select is((select state from public.friend_link_owner((select token from tok))), 'pending', 'the link shows the request is waiting');
select is_empty($$ select 1 from public.my_friends() $$, 'nobody is a friend before the owner agrees');
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public', 'a_default'], 'a pending request opens no friends-level entries');
select is_empty($$ select 1 from public.friend_requests_in() $$, 'the one who asked has nothing to answer');
select throws_ok($$ select public.respond_friend_request('00000000-0000-0000-0000-00000000000a', true) $$, 'P0001', null,
  'nobody can answer a request that was not sent to them');
select throws_ok('select 1 from public.friend_requests', '42501', null, 'requests are not readable directly');
select throws_ok('select 1 from public.friend_links', '42501', null, 'friend links are not readable directly');
select throws_ok($$ insert into public.friendships (user_a, user_b) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b') $$,
  '42501', null, 'friendships cannot be written directly');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select throws_ok($$ select public.request_friend((select token from tok)) $$, 'P0001', null, 'you cannot befriend yourself');
select results_eq('select user_id::text from public.friend_requests_in()', array['00000000-0000-0000-0000-00000000000b'],
  'the owner sees the request');
select lives_ok($$ select public.respond_friend_request('00000000-0000-0000-0000-00000000000b', true) $$, 'the owner can accept');
select throws_ok($$ select public.respond_friend_request('00000000-0000-0000-0000-00000000000b', true) $$, 'P0001', null,
  'a request can be answered once');
select results_eq('select user_id::text from public.my_friends()', array['00000000-0000-0000-0000-00000000000b'], 'the owner now has a friend');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select results_eq('select user_id::text from public.my_friends()', array['00000000-0000-0000-0000-00000000000a'], 'and so does the one who asked');
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public', 'a_default', 'a_friends'], 'friends see each other''s friends-level entries');
select lives_ok($$ select public.remove_friend('00000000-0000-0000-0000-00000000000a') $$, 'either side can end a friendship');
select is_empty($$ select 1 from public.my_friends() $$, 'the friendship is gone');
select set_eq($$ select id from public.shared_entries('00000000-0000-0000-0000-00000000000a') $$,
  array['a_public', 'a_default'], 'and so is the friends-level access');

-- A declined request leaves nothing behind.
select public.request_friend((select token from tok));
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select lives_ok($$ select public.respond_friend_request('00000000-0000-0000-0000-00000000000b', false) $$, 'the owner can decline');
select is_empty($$ select 1 from public.my_friends() $$, 'declining makes no friendship');
select is_empty($$ select 1 from public.friend_requests_in() $$, 'declining clears the request');

-- Both asked: the second request completes the friendship.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select public.my_friend_link();
reset role;
create temp table tok_b as select token from public.friend_links where user_id = '00000000-0000-0000-0000-00000000000b';
grant select on tok_b to authenticated;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select is(public.request_friend((select token from tok_b)), 'requested', 'a asks b');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select is(public.request_friend((select token from tok)), 'friends', 'b asking a back makes them friends');
select is_empty($$ select 1 from public.friend_requests_in() $$, 'no request is left over');

-- Resetting a link kills the old one.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select isnt(public.reset_friend_link(), (select token from tok), 'a reset gives a new link');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select is_empty($$ select 1 from public.friend_link_owner((select token from tok)) $$, 'the old link no longer works');
reset role;
delete from public.friendships;
delete from public.friend_requests;
drop table tok, tok_b;

-- ---- Account deletion and cleanup (#29) ----

-- d signed in 40 days ago and never redeemed; e is a member just as old.
insert into auth.users (id, email, created_at) values
  ('00000000-0000-0000-0000-00000000000d', 'stale@test', now() - interval '40 days'),
  ('00000000-0000-0000-0000-00000000000e', 'oldmember@test', now() - interval '40 days');
insert into public.members (user_id) values ('00000000-0000-0000-0000-00000000000e');

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select throws_ok('select public.delete_my_account()', 'P0001', null, 'the only admin cannot delete their account');
select throws_ok('select public.cleanup_unredeemed_accounts()', '42501', null, 'signed-in users cannot run the cleanup');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select lives_ok('select public.delete_my_account()', 'a member can delete their account');
reset role;
select is((select count(*)::int from auth.users where id = '00000000-0000-0000-0000-00000000000b'), 0,
  'deleting an account removes the login');
select is((select count(*)::int from public.entries where user_id = '00000000-0000-0000-0000-00000000000b')
  + (select count(*)::int from public.members where user_id = '00000000-0000-0000-0000-00000000000b'), 0,
  'deleting an account removes its entries and membership');
select is((select count(*)::int from public.entries where user_id = '00000000-0000-0000-0000-00000000000a'), 5,
  'deleting an account leaves other libraries alone');
select is(public.cleanup_unredeemed_accounts(), 1, 'the cleanup removes one stale account');
select set_eq($$ select email::text from auth.users where id::text like '00000000-0000-0000-0000-00000000000%' $$,
  array['admin@test', 'newcomer@test', 'noinvite@test', 'oldmember@test'],
  'the cleanup keeps members and accounts under 30 days old');
select is((select schedule from cron.job where jobname = 'cleanup-unredeemed-accounts'), '0 4 1 * *',
  'the cleanup runs monthly');

select * from finish();
rollback;
