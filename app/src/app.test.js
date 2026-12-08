// Component tests: mount the real app with a fake storage adapter and a fake
// network, then click through it. Real folder permissions and file writes can't
// be simulated here.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { readFileSync } from 'node:fs';

// Read from disk: the dev server config blocks media-archive-data*.json imports.
import { todayLocalIso } from './lib/entries.js';

const EXAMPLE = JSON.parse(readFileSync('media-archive-data.example.json', 'utf8'));

let state, App, adapter;

// Who looks at a share link follows connState: 'ok' is a member, 'needsInvite'
// is signed in without a code, anything else is signed out. ownStatus is the
// viewer's own copy of a shared item ('consumed' | 'wishlist' | '').
let ownStatus = '';
let accessRequests = [];
// Friends: requests waiting for you, your friends, and whose link ?friend=tok opens.
let fakeAdmin = false;
let friendReqs = [];
let friendList = [];
let linkOwner = { name: 'Grace Hopper', state: 'new' };

function fakeAdapter(initial, connState = 'ok', kind = 'file') {
  const calls = [];
  const account = kind === 'supabase' ? 'me@example.com' : '';
  let viewer = connState === 'ok' ? { state: 'member', email: account }
    : connState === 'needsInvite' ? { state: 'needsInvite', email: account, requestedAt: '' } : { state: 'signedOut' };
  return {
    kind,
    calls,
    async init() {
      const profile = kind === 'supabase' ? { name: 'Ada Lovelace', avatarUrl: '', isAdmin: fakeAdmin } : null;
      const signedIn = connState === 'ok' || connState === 'needsInvite';
      state.setConnection(connState, connState === 'ok' ? 'Connected' : 'Not connected', signedIn ? account : '', profile);
      return connState === 'ok' ? structuredClone(initial) : null;
    },
    async connect() { calls.push(['connect']); return null; },
    async signOut() { calls.push(['signOut']); state.setConnection('signedOut', 'Signed out.'); },
    async reconnect() { state.setConnection('ok', 'Connected'); return structuredClone(initial); },
    async saveEntry(entry, all) { calls.push(['save', entry, all.length]); },
    async deleteEntry(id, all) { calls.push(['delete', id, all.length]); },
    async replaceAll(all) { calls.push(['replaceAll', all.length]); },
    async readSecrets() { return { groq: { apiKey: 'gsk_test' } }; },
    ...(kind === 'supabase' && {
      // 'GOOD-CODE' joins; anything else is rejected like the database does.
      async redeemInvite(code) {
        calls.push(['redeem', code]);
        if (code !== 'GOOD-CODE') throw new Error('That invite code isn\'t valid. Check it and try again.');
        state.setConnection('ok', 'Connected', account, { name: 'Ada Lovelace', avatarUrl: '', isAdmin: false });
        return [];
      },
      async setDefaultVisibility(level) {
        calls.push(['setDefault', level]);
        state.setConnection('ok', 'Connected', account, { ...state.connection.profile, defaultVisibility: level });
      },
      async shareLink(entryId) { calls.push(['shareLink', entryId]); return 'tok123'; },
      async listShareLinks() { return [{ token: 'tok123', entryId: null, createdAt: '2026-10-17T00:00:00Z' }]; },
      async revokeShareLink(token) { calls.push(['revoke', token]); },
      // tok123 is the whole library; item1 is one entry (Paprika).
      async sharedByLink(token) {
        calls.push(['sharedByLink', token]);
        const all = structuredClone(initial).map((e) => ({ ...e, insights: '' }));
        if (token === 'tok123') return { ownerName: 'Ada Lovelace', entries: all };
        if (token === 'item1') return { ownerName: 'Ada Lovelace', entries: all.filter((e) => e.title === 'Paprika') };
        return null;
      },
      async friendLink() { return 'mytoken'; },
      async resetFriendLink() { adapter.calls.push(['resetFriendLink']); return 'newtoken'; },
      async friendLinkOwner(token) { adapter.calls.push(['friendLinkOwner', token]); return token === 'bad' ? null : structuredClone(linkOwner); },
      async requestFriend(token) { adapter.calls.push(['requestFriend', token]); return 'requested'; },
      async friendRequests() { return structuredClone(friendReqs); },
      async respondFriendRequest(userId, accept) {
        adapter.calls.push(['respondFriend', userId, accept]);
        const r = friendReqs.find((x) => x.userId === userId);
        friendReqs = friendReqs.filter((x) => x.userId !== userId);
        if (accept) friendList.push({ userId, name: r.name, avatarUrl: '', since: '2026-12-08T00:00:00Z' });
      },
      async friends() { return structuredClone(friendList); },
      async removeFriend(userId) { adapter.calls.push(['removeFriend', userId]); friendList = friendList.filter((f) => f.userId !== userId); },
      async friendEntries(userId) {
        adapter.calls.push(['friendEntries', userId]);
        return structuredClone(initial).filter((e) => e.title === 'Paprika').map((e) => ({ ...e, insights: '' }));
      },
      async viewer() { return structuredClone(viewer); },
      async ownStatusOf(medium, title) { calls.push(['ownStatusOf', medium, title]); return ownStatus; },
      async joinWithCode(code) {
        calls.push(['join', code]);
        if (code !== 'GOOD-CODE') throw new Error('That invite code isn\'t valid. Check it and try again.');
        viewer = { state: 'member', email: account };
      },
      async requestAccess(message) { calls.push(['requestAccess', message]); viewer = { ...viewer, requestedAt: '2026-10-20T10:00:00Z' }; },
      async listAccessRequests() { return structuredClone(accessRequests); },
      async dismissAccessRequest(userId) { calls.push(['dismiss', userId]); accessRequests = accessRequests.filter((r) => r.userId !== userId); },
      async exportAccount() {
        calls.push(['exportAccount']);
        return { exportedAt: '2026-10-19T10:00:00.000Z', account: { email: account }, entries: structuredClone(initial), shareLinks: [], invitesCreated: [] };
      },
      // Fails for an admin, like the last-admin rule in the database.
      async deleteAccount() {
        calls.push(['deleteAccount']);
        if (state.connection.profile?.isAdmin) throw new Error("You're the only admin, so this account can't be deleted.");
        state.setConnection('signedOut', 'Your account and its data have been deleted.');
      },
      async createInvite() { calls.push(['createInvite']); return { code: 'ABCD-1234-EF56', expiresAt: '2026-10-30T00:00:00Z' }; },
      async listInvites() {
        return [
          { code: 'ABCD-1234-EF56', createdAt: '2026-10-16T00:00:00Z', expiresAt: '2099-10-30T00:00:00Z', usedAt: null },
          { code: '0000-1111-2222', createdAt: '2026-09-01T00:00:00Z', expiresAt: '2026-09-15T00:00:00Z', usedAt: null },
        ];
      },
      async llmEndpoint() { return { url: 'https://proj.supabase.co/functions/v1/groq', headers: { Authorization: 'Bearer user-token', apikey: 'sb_publishable_x' } }; },
    }),
  };
}

// Fake network: Groq answers come from `groqAnswer`; lookups find nothing.
let groqAnswer;
// groqAnswer is one answer, or { library_filter, library_entry } keyed by task.
function fakeFetch(url, init) {
  const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  if (url.startsWith('https://api.groq.com/') || url.endsWith('/functions/v1/groq')) {
    const task = JSON.parse(init.body).response_format.json_schema.name;
    const answer = groqAnswer && groqAnswer[task] ? groqAnswer[task] : groqAnswer;
    return json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
  }
  if (url.includes('wbsearchentities')) return json({ search: [] });
  return json({});
}

async function mountApp(initial = EXAMPLE, connState = 'ok', kind = 'file') {
  vi.resetModules();
  state = await import('./state.js');
  App = (await import('./App.vue')).default;
  adapter = fakeAdapter(initial, connState, kind);
  state.useStorage(adapter);
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  return wrapper;
}

const titles = (w) => w.findAll('.card h3').map((h) => h.text().replace(/\s*\(\d{4}\)$/, ''));

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubGlobal('confirm', vi.fn(() => true));
  vi.stubGlobal('alert', vi.fn());
  groqAnswer = null;
  ownStatus = '';
  accessRequests = [];
  fakeAdmin = false;
  friendReqs = [];
  friendList = [];
  linkOwner = { name: 'Grace Hopper', state: 'new' };
  try { localStorage.removeItem('pendingFriend'); } catch { /* none */ }
  history.replaceState(null, '', '/');
});

const tagCounts = (w) => w.findAll('.tag-check .tag-count').map((c) => c.text());

describe('library view', () => {
  it('shows every entry and the counts', async () => {
    const w = await mountApp();
    expect(w.findAll('.card')).toHaveLength(4);
    expect(w.find('header .counts').exists()).toBe(false);
    expect(tagCounts(w)).toEqual(['1', '1', '1', '1']);
    expect(w.findAll('.tag-check .tag-icon')).toHaveLength(4);
    // Default sort: recently consumed first.
    expect(titles(w)).toEqual(['In Rainbows', 'Paprika', 'Silo', 'Steppenwolf']);
  });

  it('clicking one type tag with all on shows only that type, then toggles', async () => {
    const w = await mountApp();
    await w.find('.tag-check.film').trigger('click');
    expect(titles(w)).toEqual(['Paprika']);
    await w.find('.tag-check.book').trigger('click');
    expect(titles(w).sort()).toEqual(['Paprika', 'Steppenwolf']);
  });

  it('text search filters titles, people and notes', async () => {
    const w = await mountApp();
    await w.find('.filter-row input[type=text]').setValue('hesse');
    expect(titles(w)).toEqual(['Steppenwolf']);
    await w.find('.filter-row input[type=text]').setValue('friend');
    expect(titles(w)).toEqual(['Paprika']);
  });

  it('sorts by title; dates set by an ask still filter, with no date control', async () => {
    const w = await mountApp();
    expect(w.find('.filter-bar input[type=date]').exists()).toBe(false);
    await w.find('select').setValue('title_asc');
    expect(titles(w)).toEqual(['In Rainbows', 'Paprika', 'Silo', 'Steppenwolf']);
    state.filters.dateFrom = '2026-08-05';
    state.filters.dateTo = '2026-08-12';
    await flushPromises();
    expect(titles(w)).toEqual(['Paprika']);
  });

  it('says read, watched or listened instead of consumed', async () => {
    const w = await mountApp();
    const hover = (t) => w.findAll('.card').find((c) => c.text().includes(t)).find('.hi-date').text();
    expect(hover('Steppenwolf')).toMatch(/^Read /);
    expect(hover('Paprika')).toMatch(/^Watched /);
    expect(hover('In Rainbows')).toMatch(/^Listened /);
    expect(w.find('.grid').text()).not.toMatch(/consumed/i);
    await w.findAll('.card').find((c) => c.text().includes('Steppenwolf')).trigger('click');
    expect(w.findAll('.field label').map((l) => l.text())).toContain('Date read');
  });

  it('deletes an entry after confirming', async () => {
    const w = await mountApp();
    await w.find('.card .del').trigger('click');
    expect(confirm).toHaveBeenCalled();
    expect(w.findAll('.card')).toHaveLength(3);
    expect(adapter.calls[0][0]).toBe('delete');
  });

  it('a delete that fails puts the card back and says why', async () => {
    const w = await mountApp();
    adapter.deleteEntry = async () => { throw new Error('offline'); };
    await w.find('.card .del').trigger('click');
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(4);
    expect(alert).toHaveBeenCalledWith(expect.stringContaining('offline'));
  });

  it('shows Reconnect when the folder needs permission again', async () => {
    const w = await mountApp(EXAMPLE, 'warn');
    expect(w.find('.card').exists()).toBe(false);
    const btn = w.findAll('.filebar button').find((b) => b.text() === 'Reconnect');
    await btn.trigger('click');
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(4);
  });
});

describe('keyboard, touch and screen readers', () => {
  const card = (w, t) => w.findAll('.card').find((c) => c.text().includes(t));

  it('each card has a title button that opens the entry as a named dialog; Escape closes it', async () => {
    const w = await mountApp();
    const btn = card(w, 'Steppenwolf').find('button.card-open');
    expect(btn.text()).toContain('Steppenwolf');
    await btn.trigger('click');
    const dlg = w.find('.overlay.open [role=dialog]');
    expect(dlg.attributes('aria-modal')).toBe('true');
    await flushPromises();
    expect(dlg.find('h2').attributes('id')).toBe(dlg.attributes('aria-labelledby'));
    await dlg.trigger('keydown', { key: 'Escape' });
    expect(w.find('.overlay.open').exists()).toBe(false);
  });

  it('add and edit open as a side drawer; other dialogs stay centred', async () => {
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    expect(w.find('.overlay.open').classes()).toContain('drawer');
    await w.find('.overlay.open [role=dialog]').trigger('keydown', { key: 'Escape' });
    await card(w, 'Steppenwolf').find('button.card-open').trigger('click');
    expect(w.find('.overlay.open').classes()).toContain('drawer');
    expect(w.findAll('.overlay.drawer')).toHaveLength(1);
  });

  it('on a phone, pulling the edit sheet down closes it; a short pull or a pull from a field does not', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(max-width: 640px)' }));
    const w = await mountApp();
    await card(w, 'Steppenwolf').find('button.card-open').trigger('click');
    const ov = w.find('.overlay.open');
    const pull = async (y1, { target = ov, moves = true } = {}) => {
      await target.trigger('touchstart', { touches: [{ clientX: 200, clientY: 100 }] });
      if (moves) await ov.trigger('touchmove', { touches: [{ clientX: 202, clientY: y1 }] });
      await ov.trigger('touchend', { changedTouches: [{ clientX: 202, clientY: y1 }] });
    };
    // Follows the finger, then springs back when let go early.
    await ov.trigger('touchstart', { touches: [{ clientX: 200, clientY: 100 }] });
    await ov.trigger('touchmove', { touches: [{ clientX: 202, clientY: 130 }] });
    expect(ov.find('.form-panel').classes()).toContain('pulling');
    expect(ov.find('.form-panel').element.style.transform).toBe('translateY(30px)');
    await ov.trigger('touchend', { changedTouches: [{ clientX: 202, clientY: 130 }] });
    expect(ov.find('.form-panel').element.style.transform).toBe('');
    expect(w.find('.overlay.open').exists()).toBe(true);
    await pull(300, { target: ov.find('input[type=text]') });
    expect(w.find('.overlay.open').exists()).toBe(true);
    await pull(40); // upwards: a scroll
    expect(w.find('.overlay.open').exists()).toBe(true);
    await pull(300);
    expect(w.find('.overlay.open').exists()).toBe(false);
    vi.unstubAllGlobals();
  });

  it('pulling down does nothing on a wide screen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const w = await mountApp();
    await card(w, 'Steppenwolf').find('button.card-open').trigger('click');
    const ov = w.find('.overlay.open');
    await ov.trigger('touchstart', { touches: [{ clientX: 200, clientY: 100 }] });
    await ov.trigger('touchend', { changedTouches: [{ clientX: 200, clientY: 400 }] });
    expect(w.find('.overlay.open').exists()).toBe(true);
    vi.unstubAllGlobals();
  });

  it('type tags are focusable checkboxes named with their count', async () => {
    const w = await mountApp();
    const input = w.find('.tag-check.film input');
    expect(input.classes()).toContain('visually-hidden');
    expect(input.attributes('aria-label')).toBe('Films, 1');
    // Space on a focused checkbox arrives as a click on the input.
    await input.trigger('click');
    expect(titles(w)).toEqual(['Paprika']);
  });

  it('stars read as text, and the rating picker is buttons', async () => {
    const w = await mountApp();
    expect(card(w, 'Paprika').find('.stars').attributes('aria-label')).toMatch(/^(Rated \d of 5|Not rated)$/);
    await card(w, 'Paprika').trigger('click');
    const stars = w.findAll('.star-pick button');
    expect(stars.map((b) => b.attributes('aria-label'))).toEqual(['1 of 5', '2 of 5', '3 of 5', '4 of 5', '5 of 5']);
    await stars[1].trigger('click');
    expect(w.findAll('.star-pick button.on')).toHaveLength(2);
    expect(stars[1].attributes('aria-pressed')).toBe('true');
  });

  it('Delete in the dialog removes the entry and closes it (phones have no hover ×)', async () => {
    const w = await mountApp();
    await card(w, 'Steppenwolf').trigger('click');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Delete').trigger('click');
    expect(confirm).toHaveBeenCalled();
    expect(w.findAll('.card')).toHaveLength(3);
    expect(w.find('.overlay.open').exists()).toBe(false);
  });

  it('Escape closes the account menu', async () => {
    const w = await mountApp();
    await w.find('.account-menu .icon-btn').trigger('click');
    expect(w.find('.account-menu .popover').classes()).toContain('open');
    await w.find('.account-menu').trigger('keydown', { key: 'Escape' });
    expect(w.find('.account-menu .popover').classes()).not.toContain('open');
  });
});

describe('sticky header on scroll', () => {
  const scrollTo = async (y) => {
    window.scrollY = y;
    window.dispatchEvent(new Event('scroll'));
    await flushPromises();
  };
  afterEach(() => { window.scrollY = 0; vi.unstubAllGlobals(); });

  it('tracks the header by its border box, so the filter bar sticks flush under it', async () => {
    const observed = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb; } observe(el, opts) { observed.push(opts); this.cb(); } disconnect() {} });
    const w = await mountApp();
    expect(observed).toEqual([{ box: 'border-box' }]);
    expect(document.documentElement.style.getPropertyValue('--header-h')).toMatch(/px$/);
    w.unmount();
  });

  it('compacts the header, tucks the filters going down and brings them back going up', async () => {
    const w = await mountApp();
    const header = () => w.find('header.top').classes();
    const bar = () => w.find('.filter-bar').classes();
    expect(header()).not.toContain('compact');
    await scrollTo(30);
    expect(header()).not.toContain('compact');
    await scrollTo(300);
    expect(header()).toContain('compact');
    expect(bar()).toContain('tucked');
    await scrollTo(250);
    expect(bar()).not.toContain('tucked');
    expect(header()).toContain('compact');
    await scrollTo(0);
    expect(header()).not.toContain('compact');
    w.unmount();
  });

  it('Tab into the tucked filter bar brings it back', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'file');
    await scrollTo(300);
    expect(w.find('.filter-bar').classes()).toContain('tucked');
    w.find('.filter-bar input[type=text]').element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flushPromises();
    expect(w.find('.filter-bar').classes()).not.toContain('tucked');
    w.unmount();
  });
});

describe('signing in (Supabase storage)', () => {
  it('signed out: shows only the sign-in button, which starts Google sign-in', async () => {
    const w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(w.find('.card').exists()).toBe(false);
    expect(w.find('.add-new-btn').exists()).toBe(false);
    await w.findAll('button').find((b) => b.text() === 'Sign in with Google').trigger('click');
    expect(adapter.calls).toEqual([['connect']]);
  });

  it('shows the Google picture, and initials if it fails to load', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    state.setConnection('ok', 'Connected', 'me@example.com', { name: 'Ada Lovelace', avatarUrl: 'https://lh3.googleusercontent.com/a/pic' });
    await flushPromises();
    const img = w.find('.avatar img');
    expect(img.attributes('src')).toBe('https://lh3.googleusercontent.com/a/pic');
    expect(img.attributes('referrerpolicy')).toBe('no-referrer');
    await img.trigger('error');
    expect(w.find('.avatar-initials').text()).toBe('AL');
  });

  it('the header shows the logo in place of a text title', async () => {
    const w = await mountApp();
    const logo = w.find('header.top h1.logo svg');
    expect(logo.attributes('aria-label')).toBe('media.json');
    expect(logo.find('text').text()).toBe('media.json');
  });

  it('file mode: the ⚙ menu has folder actions and no Sign out', async () => {
    const w = await mountApp();
    expect(w.find('.avatar-btn').exists()).toBe(false);
    await w.find('.account-menu .icon-btn').trigger('click');
    const labels = w.findAll('.account-menu .popover button').map((b) => b.text());
    expect(labels).toEqual(['Change folder', 'Diagnose connection', 'Export / Import JSON']);
  });

  it('signed in: shows the account, no folder controls, and signs out', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    // An avatar instead of the email: initials when there's no picture, email on hover.
    expect(w.find('.header-right').text() + w.find('.avatar-btn').text()).not.toContain('me@example.com');
    expect(w.find('.avatar').attributes('title')).toBe('Ada Lovelace (me@example.com)');
    expect(w.find('.avatar-initials').text()).toBe('AL');
    expect(w.find('.icon-btn').exists()).toBe(false);
    // One menu, opened from the avatar: who you are, settings, Sign out.
    await w.find('.avatar-btn').trigger('click');
    const menu = w.find('.account-menu .popover');
    expect(menu.classes()).toContain('open');
    expect(menu.find('.menu-who').text()).toContain('me@example.com');
    expect(menu.findAll('button').map((b) => b.text())).toEqual(['Sharing', 'Friends', 'Diagnose connection', 'Export / Import JSON', 'Your data', 'Sign out']);
    await menu.findAll('button').find((b) => b.text() === 'Sign out').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['signOut']);
    expect(w.find('.card').exists()).toBe(false);
    expect(w.text()).toContain('Sign in with Google');
    expect(w.find('.gsi-btn .gsi-logo').exists()).toBe(true);
  });
});

describe('invites', () => {
  it('a new account without an invite sees only the code field; a bad code shows the error', async () => {
    const w = await mountApp(EXAMPLE, 'needsInvite', 'supabase');
    expect(w.find('.card').exists()).toBe(false);
    expect(w.find('.add-new-btn').exists()).toBe(false);
    expect(w.find('.redeem').text()).toContain('me@example.com');
    await w.find('.redeem input').setValue('nope');
    await w.find('.redeem').trigger('submit');
    await flushPromises();
    expect(w.find('.redeem-error').text()).toContain("isn't valid");
    await w.find('.redeem input').setValue('GOOD-CODE');
    await w.find('.redeem').trigger('submit');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['redeem', 'GOOD-CODE']);
    expect(w.find('.redeem').exists()).toBe(false);
    expect(w.text()).toContain('Nothing here yet');
  });

  it('an invite link survives the sign-in round trip and fills in the code', async () => {
    window.history.replaceState(null, '', '/?invite=ABCD-1234-EF56');
    let w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(w.text()).toContain("You've been invited");
    expect(window.location.search).toBe('');
    w.unmount();
    w = await mountApp(EXAMPLE, 'needsInvite', 'supabase');
    expect(w.find('.redeem input').element.value).toBe('ABCD-1234-EF56');
    localStorage.clear();
  });

  it('only admins see Invite someone; it creates a code and lists recent ones', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.find('.avatar-btn').trigger('click');
    expect(w.findAll('.account-menu .popover button').map((b) => b.text())).not.toContain('Invite someone');
    state.setConnection('ok', 'Connected', 'me@example.com', { name: 'Ada Lovelace', avatarUrl: '', isAdmin: true });
    await flushPromises();
    await w.findAll('.account-menu .popover button').find((b) => b.text() === 'Invite someone').trigger('click');
    await flushPromises();
    expect(w.find('.invite-list').text()).toContain('unused, expires');
    expect(w.find('.invite-list').text()).toContain('expired');
    await w.findAll('button').find((b) => b.text() === 'Create invite code').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['createInvite']);
    expect(w.find('.invite-code').text()).toBe('ABCD-1234-EF56');
    expect(w.find('.invite-new input').element.value).toMatch(/\?invite=ABCD-1234-EF56$/);
  });

  it('admins see who asked for a code, can make one to email them, or dismiss', async () => {
    accessRequests = [
      { userId: 'u9', email: 'grace@example.com', name: 'Grace Hopper', message: 'Ada shared a film with me', createdAt: '2026-10-20T10:00:00Z' },
      { userId: 'u8', email: 'alan@example.com', name: '', message: '', createdAt: '2026-10-19T10:00:00Z' },
    ];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    state.setConnection('ok', 'Connected', 'me@example.com', { name: 'Ada Lovelace', avatarUrl: '', isAdmin: true });
    await flushPromises();
    await w.find('.avatar-btn').trigger('click');
    await w.findAll('.account-menu .popover button').find((b) => b.text() === 'Invite someone').trigger('click');
    await flushPromises();
    const items = () => w.findAll('.request-list li');
    expect(items()).toHaveLength(2);
    expect(items()[0].text()).toContain('Ada shared a film with me');
    await items()[0].findAll('button').find((b) => b.text() === 'Create code').trigger('click');
    await flushPromises();
    expect(w.find('.invite-new label').text()).toBe('New code for Grace Hopper');
    const mail = w.find('.invite-new a').attributes('href');
    expect(mail).toMatch(/^mailto:grace%40example\.com\?/);
    expect(decodeURIComponent(mail)).toContain('?invite=ABCD-1234-EF56');
    await items()[1].findAll('button').find((b) => b.text() === 'Dismiss').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['dismiss', 'u8']);
    expect(items()).toHaveLength(1);
  });
});

describe('your data (#29)', () => {
  const openYourData = async (w) => {
    await w.find('.avatar-btn').trigger('click');
    await w.findAll('.account-menu .popover button').find((b) => b.text() === 'Your data').trigger('click');
  };

  it('the sign-in screen links the privacy policy', async () => {
    const w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(w.find('.setup-foot a').attributes('href')).toBe('privacy.html');
  });

  it('downloads everything as one JSON file', async () => {
    const blobs = [];
    URL.createObjectURL = vi.fn((b) => { blobs.push(b); return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await openYourData(w);
    await w.findAll('button').find((b) => b.text() === 'Download my data').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['exportAccount']);
    expect(click.mock.contexts[0].download).toBe('my-media-data-2026-10-19.json');
    expect(JSON.parse(await blobs[0].text()).entries).toHaveLength(EXAMPLE.length);
    expect(w.text()).toContain(`Downloaded ${EXAMPLE.length} entries.`);
    click.mockRestore();
  });

  it('deletes the account only after typing delete, then shows the sign-in screen', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await openYourData(w);
    await w.findAll('button').find((b) => b.text() === 'Delete my account…').trigger('click');
    const go = () => w.findAll('button').find((b) => b.text() === 'Delete everything');
    await w.find('.account-delete input').setValue('yes');
    expect(go().attributes('disabled')).toBeDefined();
    await w.find('.account-delete input').setValue('Delete');
    await w.find('.account-delete form').trigger('submit');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['deleteAccount']);
    expect(w.find('.card').exists()).toBe(false);
    expect(w.text()).toContain('Your account and its data have been deleted.');
    expect(w.text()).toContain('Sign in with Google');
  });

  it('shows why a deletion was refused', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    state.setConnection('ok', 'Connected', 'me@example.com', { name: 'Ada Lovelace', avatarUrl: '', isAdmin: true });
    await flushPromises();
    await openYourData(w);
    await w.findAll('button').find((b) => b.text() === 'Delete my account…').trigger('click');
    await w.find('.account-delete input').setValue('delete');
    await w.find('.account-delete form').trigger('submit');
    await flushPromises();
    expect(w.text()).toContain("You're the only admin");
    expect(w.findAll('.card')).toHaveLength(EXAMPLE.length);
  });

  it('a new account waiting for an invite can still delete itself', async () => {
    const w = await mountApp(EXAMPLE, 'needsInvite', 'supabase');
    await w.find('.redeem .link-btn').trigger('click');
    expect(w.find('.account-delete').exists()).toBe(true);
  });
});

describe('sharing', () => {
  it('online, an entry follows the library default unless set, and shows a badge when not public', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    state.setConnection('ok', 'Connected', 'me@example.com', { name: 'Ada Lovelace', avatarUrl: '', defaultVisibility: 'public' });
    await flushPromises();
    // EXAMPLE[1] (Steppenwolf) is explicitly private; the rest follow the default.
    expect(w.findAll('.level-badge').map((b) => b.text())).toEqual(['Only me']);
    const card = w.findAll('.card').find((c) => c.text().includes('Paprika'));
    await card.trigger('click');
    const select = w.find('.visibility-field select');
    expect(select.element.value).toBe('');
    expect(select.find('option').text()).toContain('Library default (Public');
    await select.setValue('friends');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Paprika', visibility: 'friends' });
    expect(w.findAll('.level-badge').map((b) => b.text()).sort()).toEqual(['Friends', 'Only me']);
  });

  it('an entry can be shared by link from its form', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.findAll('.card')[0].trigger('click');
    await w.findAll('button').find((b) => b.text() === 'Copy share link').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['shareLink', EXAMPLE.find((e) => e.title === 'In Rainbows').id]);
  });

  it('a consumed card copies its share link without opening the entry', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const card = w.findAll('.card').find((c) => c.text().includes('Paprika'));
    await card.find('button.share').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['shareLink', EXAMPLE.find((e) => e.title === 'Paprika').id]);
    expect(writeText.mock.calls[0][0]).toBe('https://content-library-share.nslatiner.workers.dev/s/tok123');
    expect(card.find('.share-note').text()).toBe('Link copied');
    expect(w.find('.overlay.open').exists()).toBe(false);
  });

  it('file mode has no sharing controls', async () => {
    const w = await mountApp();
    expect(w.find('.card .share').exists()).toBe(false);
    expect(w.find('.level-badge').exists()).toBe(false);
    await w.findAll('.card')[0].trigger('click');
    expect(w.find('.visibility-field').exists()).toBe(false);
  });

  it('Sharing settings change the default, copy a library link and revoke links', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.find('.avatar-btn').trigger('click');
    await w.findAll('.account-menu .popover button').find((b) => b.text() === 'Sharing').trigger('click');
    await flushPromises();
    const panel = w.findAll('.form-panel').find((p) => p.find('h2').text() === 'Sharing');
    await panel.find('select').setValue('public');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['setDefault', 'public']);
    await panel.findAll('button').find((b) => b.text() === 'Copy library link').trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['shareLink', null]);
    expect(panel.find('.share-list').text()).toContain('Whole library');
    await panel.findAll('button').find((b) => b.text() === 'Revoke').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)).toEqual(['revoke', 'tok123']);
  });

  it('a share link opens a read-only library without signing in', async () => {
    window.history.replaceState(null, '', '/?share=tok123');
    const w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(adapter.calls[0]).toEqual(['sharedByLink', 'tok123']);
    expect(w.find('.filebar').text()).toContain('Shared by Ada Lovelace');
    expect(w.find('.list-toggle').exists()).toBe(false);
    expect(w.findAll('.card')).toHaveLength(4);
    expect(w.find('.card .del').exists()).toBe(false);
    expect(w.find('.add-new-btn').exists()).toBe(false);
    expect(w.text()).not.toContain('Sign in with Google');
    expect(w.find('.hi-note').exists()).toBe(false);
    // No dialog in a shared view: a tap shows what hover shows.
    const c = w.findAll('.card').find((x) => x.find('.hover-info').exists());
    await c.trigger('click');
    expect(c.classes()).toContain('peek');
    expect(w.find('.overlay.open').exists()).toBe(false);
    window.history.replaceState(null, '', '/');
  });

  describe('one shared item', () => {
    const PAPRIKA = EXAMPLE.find((e) => e.title === 'Paprika');
    const openItem = (connState) => { window.history.replaceState(null, '', '/?share=item1'); return mountApp(EXAMPLE, connState, 'supabase'); };
    afterEach(() => { window.history.replaceState(null, '', '/'); sessionStorage.clear(); });

    it('signed out: shows the details, never the note, and offers sign-in that comes back here', async () => {
      let w = await openItem('signedOut');
      const item = w.find('.shared-item');
      expect(item.find('.si-title').text()).toContain('Paprika');
      expect(item.text()).toContain("Ada Lovelace's rating");
      expect(item.text()).not.toContain(PAPRIKA.insights);
      expect(w.find('.card').exists()).toBe(false);
      await item.find('.gsi-btn').trigger('click');
      expect(adapter.calls.at(-1)).toEqual(['connect']);
      expect(sessionStorage.getItem('pendingShare')).toBe('item1');
      w.unmount();
      // Google returns to the bare page, signed in.
      window.history.replaceState(null, '', '/');
      w = await mountApp(EXAMPLE, 'ok', 'supabase');
      expect(adapter.calls[0]).toEqual(['sharedByLink', 'item1']);
      expect(window.location.search).toBe('?share=item1');
      expect(sessionStorage.getItem('pendingShare')).toBe(null);
      expect(w.find('.si-action').text()).toContain('Save to my wishlist');
    });

    it('a member saves a copy to their wishlist with their own note', async () => {
      const w = await openItem('ok');
      expect(adapter.calls).toContainEqual(['ownStatusOf', 'film', 'Paprika']);
      await w.find('#si-note').setValue('  Ada says watch it on a big screen ');
      await w.find('.si-action form').trigger('submit');
      await flushPromises();
      const [op, wish] = adapter.calls.at(-1);
      expect(op).toBe('save');
      expect(wish).toMatchObject({ title: 'Paprika', medium: 'film', status: 'wishlist', rating: 0, dateConsumed: '', visibility: '', insights: 'Ada says watch it on a big screen' });
      expect(wish.id).not.toBe(PAPRIKA.id);
      expect(w.find('.si-action').text()).toContain('On your wishlist');
      expect(w.find('#si-note').exists()).toBe(false);
    });

    it('a member who already logged it is told so, with no save button', async () => {
      ownStatus = 'consumed';
      const w = await openItem('ok');
      expect(w.find('.si-action').text()).toContain('Already in your library');
      expect(w.find('.si-action').text()).not.toContain('Save to my wishlist');
    });

    it('signed in without a code: a bad code shows the error, a good one unlocks saving', async () => {
      const w = await openItem('needsInvite');
      await w.find('.si-action input').setValue('NOPE');
      await w.find('.si-action .redeem-row').trigger('submit');
      await flushPromises();
      expect(w.find('.si-action .status').text()).toContain("isn't valid");
      await w.find('.si-action input').setValue('GOOD-CODE');
      await w.find('.si-action .redeem-row').trigger('submit');
      await flushPromises();
      expect(adapter.calls).toContainEqual(['join', 'GOOD-CODE']);
      expect(w.find('.si-action').text()).toContain('Save to my wishlist');
    });

    it('signed in without a code: can ask the admin for one', async () => {
      const w = await openItem('needsInvite');
      await w.findAll('.si-action button').find((b) => b.text() === 'No code? Ask for one').trigger('click');
      await w.find('#si-message').setValue('Ada shared Paprika with me');
      await w.find('.si-ask').trigger('submit');
      await flushPromises();
      expect(adapter.calls).toContainEqual(['requestAccess', 'Ada shared Paprika with me']);
      expect(w.find('.si-action').text()).toContain('You asked for a code on');
      expect(w.find('.si-ask').exists()).toBe(false);
    });
  });

  it('a revoked share link says so', async () => {
    window.history.replaceState(null, '', '/?share=gone');
    const w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(w.find('.filebar').text()).toContain('revoked');
    expect(w.find('.card').exists()).toBe(false);
    window.history.replaceState(null, '', '/');
  });
});

describe('notification dot', () => {
  const dot = (w) => w.find('.avatar-btn .notify-dot');

  it('is off when nothing is waiting', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(dot(w).exists()).toBe(false);
  });

  it('shows for a friend request and clears once answered', async () => {
    friendReqs = [{ userId: 'u1', name: 'Grace Hopper', avatarUrl: '', createdAt: '2026-12-07T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(dot(w).exists()).toBe(true);
    expect(w.find('.avatar-btn').attributes('aria-label')).toContain('waiting');
    await w.find('.avatar-btn').trigger('click');
    await w.findAll('.popover button').find((b) => b.text().startsWith('Friends')).trigger('click');
    await flushPromises();
    await w.findAll('.share-list li')[0].findAll('button')[0].trigger('click');
    await flushPromises();
    expect(dot(w).exists()).toBe(false);
  });

  it('shows for an admin with a sign-up request, and clears when it is dismissed', async () => {
    fakeAdmin = true;
    accessRequests = [{ userId: 'u9', email: 'new@example.com', name: 'New Person', message: '', createdAt: '2026-12-07T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(dot(w).exists()).toBe(true);
    await w.find('.avatar-btn').trigger('click');
    expect(w.findAll('.popover button').map((b) => b.text())).toContain('Invite someone (1 waiting)');
    await w.findAll('.popover button').find((b) => b.text().startsWith('Invite someone')).trigger('click');
    await flushPromises();
    await w.findAll('button').find((b) => b.text() === 'Dismiss').trigger('click');
    await flushPromises();
    expect(dot(w).exists()).toBe(false);
  });

  it('sign-up requests do not light the dot for a non-admin', async () => {
    accessRequests = [{ userId: 'u9', email: 'new@example.com', name: 'New Person', message: '', createdAt: '2026-12-07T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(dot(w).exists()).toBe(false);
  });
});

describe('friends (#34, #35)', () => {
  const openFriends = async (w) => {
    await w.find('.avatar-btn').trigger('click');
    await w.findAll('.popover button').find((b) => b.text().startsWith('Friends')).trigger('click');
    await flushPromises();
  };
  const btn = (w, label) => w.findAll('button').find((b) => b.text() === label);

  it('file mode has no Friends item', async () => {
    const w = await mountApp();
    expect(w.findAll('.popover button').map((b) => b.text())).not.toContain('Friends');
  });

  it('the menu shows how many requests are waiting', async () => {
    friendReqs = [{ userId: 'u1', name: 'Grace Hopper', avatarUrl: '', createdAt: '2026-12-07T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(w.findAll('.popover button').map((b) => b.text())).toContain('Friends (1 waiting)');
  });

  it('copies your friend link', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openFriends(w);
    await btn(w, 'Copy friend link').trigger('click');
    await flushPromises();
    expect(writeText.mock.calls[0][0]).toMatch(/\?friend=mytoken$/);
  });

  it('accepting a request makes a friend, and declining drops it', async () => {
    friendReqs = [
      { userId: 'u1', name: 'Grace Hopper', avatarUrl: '', createdAt: '2026-12-07T00:00:00Z' },
      { userId: 'u2', name: 'Alan Turing', avatarUrl: '', createdAt: '2026-12-07T01:00:00Z' },
    ];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await openFriends(w);
    expect(w.text()).toContain('Grace Hopper wants to be friends');
    await w.findAll('.share-list li')[0].findAll('button')[0].trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['respondFriend', 'u1', true]);
    expect(w.text()).toContain('Grace Hopper is now your friend');
    await w.findAll('.share-list li').find((li) => li.text().includes('Alan Turing')).findAll('button')[1].trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['respondFriend', 'u2', false]);
    expect(w.text()).not.toContain('Alan Turing wants');
    // The waiting count on the menu is cleared.
    expect(w.findAll('.popover button').map((b) => b.text())).toContain('Friends');
  });

  it('a friend link asks before sending the request, then waits for the other side', async () => {
    history.replaceState(null, '', '/?friend=tok');
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(w.text()).toContain('Grace Hopper sent you their friend link');
    expect(adapter.calls.some((c) => c[0] === 'requestFriend')).toBe(false);
    await btn(w, 'Send request').trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['requestFriend', 'tok']);
    expect(w.text()).toContain('Grace Hopper has to accept it before anything is shared');
    expect(localStorage.getItem('pendingFriend')).toBeNull();
  });

  it('"Not now" sends nothing and forgets the link', async () => {
    history.replaceState(null, '', '/?friend=tok');
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await btn(w, 'Not now').trigger('click');
    await flushPromises();
    expect(adapter.calls.some((c) => c[0] === 'requestFriend')).toBe(false);
    expect(localStorage.getItem('pendingFriend')).toBeNull();
  });

  it('your own link, an existing friend and a bad link are explained, not sent', async () => {
    linkOwner = { name: 'Ada Lovelace', state: 'self' };
    history.replaceState(null, '', '/?friend=tok');
    let w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(w.text()).toContain('your own friend link');
    expect(btn(w, 'Send request')).toBeUndefined();
    w.unmount();
    document.body.innerHTML = '';
    history.replaceState(null, '', '/?friend=bad');
    w = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(w.text()).toContain('friend link doesn\'t work any more');
  });

  it('the link survives sign-in and the invite code, and is answered afterwards', async () => {
    history.replaceState(null, '', '/?friend=tok');
    const w = await mountApp(EXAMPLE, 'signedOut', 'supabase');
    expect(w.text()).toContain('sent a friend link');
    expect(localStorage.getItem('pendingFriend')).toBe('tok');
    w.unmount();
    document.body.innerHTML = '';
    const w2 = await mountApp(EXAMPLE, 'ok', 'supabase');
    expect(w2.text()).toContain('Grace Hopper sent you their friend link');
  });

  it('opens a friend\'s library read-only and goes back', async () => {
    friendList = [{ userId: 'u1', name: 'Grace Hopper', avatarUrl: '', since: '2026-12-01T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await openFriends(w);
    await btn(w, 'View library').trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['friendEntries', 'u1']);
    expect(w.find('.friend-bar').text()).toContain("Grace Hopper's library");
    expect(titles(w)).toEqual(['Paprika']);
    // Read-only: opening a card doesn't open the edit form.
    await w.find('.card').trigger('click');
    expect(w.find('.overlay.open').exists()).toBe(false);
    expect(w.find('.add-new-btn').exists()).toBe(true);
    await btn(w, 'Back to my library').trigger('click');
    await flushPromises();
    expect(w.find('.friend-bar').exists()).toBe(false);
    expect(titles(w).length).toBeGreaterThan(1);
  });

  it('removing a friend asks first', async () => {
    friendList = [{ userId: 'u1', name: 'Grace Hopper', avatarUrl: '', since: '2026-12-01T00:00:00Z' }];
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await openFriends(w);
    confirm.mockReturnValueOnce(false);
    await btn(w, 'Remove').trigger('click');
    await flushPromises();
    expect(adapter.calls.some((c) => c[0] === 'removeFriend')).toBe(false);
    await btn(w, 'Remove').trigger('click');
    await flushPromises();
    expect(adapter.calls).toContainEqual(['removeFriend', 'u1']);
    expect(w.text()).toContain('No friends yet');
  });
});

describe('add and edit', () => {
  it('adds an entry through the manual form', async () => {
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Film').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Perfect Blue');
    await manual.findAll('.star-pick button')[3].trigger('click');
    await manual.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(5);
    const [, saved, total] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ medium: 'film', title: 'Perfect Blue', rating: 4 });
    expect(saved.id).toMatch(/^e_\d+_/);
    expect(total).toBe(5);
  });

  it('a save that fails keeps the form open with the error and adds nothing', async () => {
    const w = await mountApp();
    adapter.saveEntry = async () => { throw new Error('Could not save: offline'); };
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Perfect Blue');
    await manual.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(4);
    expect(manual.text()).toContain('Could not save: offline. Try again.');
    expect(manual.isVisible()).toBe(true);
  });

  it('refuses to save without a title', async () => {
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    expect(w.text()).toContain('Title is required.');
    expect(adapter.calls).toHaveLength(0);
  });

  it('editing keeps fields the form does not show (external ids)', async () => {
    const withId = EXAMPLE.map((e, i) => (i === 0 ? { ...e, wikidataId: 'Q1' } : e));
    const w = await mountApp(withId);
    await w.findAll('.card').find((c) => c.text().includes('Paprika')).trigger('click');
    expect(w.find('.view-tabs').isVisible()).toBe(false);
    await w.find('.title-row input').setValue('paprika');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    const [, saved] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ id: EXAMPLE[0].id, title: 'paprika', wikidataId: 'Q1', dateAdded: EXAMPLE[0].dateAdded });
  });

  it('drops external ids when the title changes to another work', async () => {
    const withId = EXAMPLE.map((e, i) => (i === 0 ? { ...e, wikidataId: 'Q1' } : e));
    const w = await mountApp(withId);
    await w.findAll('.card').find((c) => c.text().includes('Paprika')).trigger('click');
    await w.find('.title-row input').setValue('Perfect Blue');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    const [, saved] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ title: 'Perfect Blue', wikidataId: '', openlibraryId: '', itunesId: '' });
  });

  it('Look up stores the Wikidata id, and Open Library work id for books', async () => {
    const entity = { claims: { P648: [{ mainsnak: { datavalue: { value: 'OL123W' } } }] } };
    fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('wbsearchentities')) return json({ search: [{ id: 'Q42', label: 'Dune', description: '1965 novel by Frank Herbert' }] });
      if (url.includes('wbgetentities')) return json({ entities: { Q42: entity } });
      return fakeFetch(url, init);
    });
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Book').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Dune');
    // A cover already set skips the image checks, which jsdom can't load.
    await manual.find('input[placeholder^="Auto-filled by Look up"]').setValue('https://example.com/dune.jpg');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await flushPromises();
    await manual.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    const [, saved] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ title: 'Dune', wikidataId: 'Q42', openlibraryId: 'OL123W', musicbrainzId: '', itunesId: '' });
    // Wikimedia's User-Agent policy (#30).
    const wd = fetch.mock.calls.filter(([u]) => u.includes('wikidata.org'));
    expect(wd.length).toBeGreaterThan(0);
    wd.forEach(([, init]) => expect(init.headers['Api-User-Agent']).toContain('github.com/slatiner/content-library'));
  });

  it('Look up for a book prefers the Wikipedia cover over Open Library', async () => {
    const wpCover = 'https://upload.wikimedia.org/wikipedia/en/a/a4/Dune_cover.jpg';
    fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('wbsearchentities')) return json({ search: [{ id: 'Q42', label: 'Dune', description: '1965 novel by Frank Herbert' }] });
      if (url.includes('wbgetentities')) return json({ entities: { Q42: { claims: {}, sitelinks: { enwiki: { title: 'Dune (novel)' } } } } });
      if (url.includes('/page/summary/Dune_(novel)')) return json({ originalimage: { source: wpCover } });
      if (url.includes('openlibrary.org/search.json')) return json({ docs: [{ key: '/works/OL1W', cover_i: 99 }] });
      return fakeFetch(url, init);
    });
    // jsdom loads no images: report every one as a 2:3 portrait.
    vi.stubGlobal('Image', class {
      set src(v) { this.naturalWidth = 400; this.naturalHeight = 600; setTimeout(() => this.onload && this.onload()); }
    });
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Book').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Dune');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await vi.waitFor(() => expect(manual.find('input[placeholder^="Auto-filled by Look up"]').element.value).toBe(wpCover));
  });

  it('Look up for music fills from MusicBrainz and stores its id', async () => {
    fetch.mockImplementation((url, init) => {
      if (url.startsWith('https://musicbrainz.org/ws/2/release-group')) {
        return Promise.resolve(new Response(JSON.stringify({ 'release-groups': [
          { id: 'mb-1', title: 'OK Computer', 'primary-type': 'Album', 'first-release-date': '1997-05-21', 'artist-credit': [{ name: 'Radiohead' }] },
        ] })));
      }
      return fakeFetch(url, init);
    });
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Music').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('OK Computer');
    await manual.find('input[placeholder^="Auto-filled by Look up"]').setValue('https://example.com/okc.jpg');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Filled artist, year, and cover from MusicBrainz');
    await manual.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    const [, saved] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ title: 'OK Computer', year: '1997', musicbrainzId: 'mb-1', itunesId: '' });
    expect(fetch.mock.calls.some(([u]) => u.includes('itunes.apple.com'))).toBe(false);
  });

  it('Look up suggests only items of the chosen medium, and fills a single exact match', async () => {
    const urls = [];
    const page = (index, title, label, description) => ({ index, title, entityterms: { label: [label], description: [description] } });
    fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('generator=search')) {
        urls.push(decodeURIComponent(url));
        const heat = url.includes('Heat');
        return json({ query: { pages: heat
          ? { a: page(2, 'Q2', 'Heat', '1972 film'), b: page(1, 'Q1', 'Heat', '1995 film'), c: page(3, 'Q3', 'White Heat', '1949 film') }
          : { a: page(1, 'Q9', 'Paprika', '2006 film'), b: page(2, 'Q8', 'Paprika Girl', '1990 film') } } });
      }
      if (url.includes('wbgetentities')) return json({ entities: { Q9: { claims: {} } } });
      return fakeFetch(url, init);
    });
    const w = await mountApp(EXAMPLE.slice(1)); // without Paprika, which it adds
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Film').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Heat');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await flushPromises();
    expect(urls[0]).toContain('haswbstatement:P31=Q11424');
    expect(manual.findAll('.suggest-item').map((b) => b.text())).toEqual([
      expect.stringContaining('1995 film'), expect.stringContaining('1972 film'), expect.stringContaining('1949 film'),
    ]);
    await manual.find('.suggest-skip').trigger('click');
    await manual.find('.title-row input').setValue('Paprika');
    await manual.find('input[placeholder^="Auto-filled by Look up"]').setValue('https://example.com/p.jpg');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await flushPromises();
    expect(manual.findAll('.suggest-item')).toHaveLength(0);
    await manual.findAll('.form-actions button').find((b) => b.text() === 'Save').trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Paprika', wikidataId: 'Q9' });
  });

  it('a lookup answer for a title changed since is dropped', async () => {
    let release;
    fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('generator=search')) {
        return new Promise((r) => { release = () => r(new Response(JSON.stringify({ query: { pages: {
          a: { index: 1, title: 'Q1', entityterms: { label: ['Heat'], description: ['1995 film'] } },
          b: { index: 2, title: 'Q2', entityterms: { label: ['Heat'], description: ['1972 film'] } },
        } } }))); });
      }
      if (url.includes('wbgetentities')) return json({ entities: {} });
      return fakeFetch(url, init);
    });
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Film').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    await manual.find('.title-row input').setValue('Heat');
    await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
    await flushPromises();
    await manual.find('.title-row input').setValue('Paprika');
    release();
    await flushPromises();
    expect(manual.findAll('.suggest-item')).toHaveLength(0);
    expect(manual.find('.title-row input').element.value).toBe('Paprika');
    expect(manual.findAll('button').find((b) => b.text() === 'Look up').element.disabled).toBe(false);
  });

  it('picking a suggestion names the entry after it, not after what was typed', async () => {
    fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('generator=search')) return json({ query: { pages: {
        a: { index: 1, title: 'Q1', entityterms: { label: ['Heat'], description: ['1995 film'] } },
        c: { index: 3, title: 'Q2', entityterms: { label: ['Heat'], description: ['1972 film'] } },
        b: { index: 2, title: 'Q3', entityterms: { label: ['White Heat'], description: ['1949 film'] } },
      } } });
      if (url.includes('wbgetentities')) return json({ entities: { Q3: { claims: {} } } });
      return fakeFetch(url, init);
    });
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    await w.findAll('.view-tabs button')[1].trigger('click');
    await w.findAll('.medium-toggle button').find((b) => b.text() === 'Film').trigger('click');
    const manual = w.findAll('.form-panel')[0];
    const lookUp = async (typed) => {
      await manual.find('.title-row input').setValue(typed);
      await manual.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
      await flushPromises();
    };
    await lookUp('heat');
    await manual.findAll('.suggest-item').find((b) => b.text().includes('1949')).trigger('click');
    await flushPromises();
    expect(manual.find('.title-row input').element.value).toBe('White Heat');
    // One exact match fills straight away, with its own capitalization.
    await lookUp('white heat');
    expect(manual.find('.title-row input').element.value).toBe('White Heat');
  });

  describe('the add / edit form layout', () => {
    const openManual = async (w) => {
      await w.find('.add-new-btn').trigger('click');
      await w.findAll('.view-tabs button')[1].trigger('click');
      return w.findAll('.form-panel')[0];
    };
    const mockSearch = (pages) => fetch.mockImplementation((url, init) => {
      const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
      if (url.includes('generator=search')) return json({ query: { pages } });
      if (url.includes('wbgetentities')) return json({ entities: { Q9: { claims: {} } } });
      return fakeFetch(url, init);
    });

    it('a new entry shows only type, title and Look up until Look up fills it; Enter runs Look up', async () => {
      mockSearch({ a: { index: 1, title: 'Q9', entityterms: { label: ['Paprika'], description: ['2006 film'] } } });
      const w = await mountApp();
      const f = await openManual(w);
      expect(f.find('.entry-head').isVisible()).toBe(false);
      expect(f.find('.form-section.take').isVisible()).toBe(false);
      expect(f.find('#entry-cover').isVisible()).toBe(false);
      expect(f.findAll('.section-toggle').some((b) => b.isVisible())).toBe(false);
      expect(f.find('#entry-title').isVisible()).toBe(true);
      await f.findAll('.medium-toggle button').find((b) => b.text() === 'Film').trigger('click');
      await f.find('#entry-title').setValue('Paprika');
      await f.find('#entry-title').trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(f.find('.entry-head').isVisible()).toBe(true);
      expect(f.find('.entry-head').text()).toContain('Paprika');
      // Filled: Details fold away, and open from the toggle.
      const details = f.findAll('.section-toggle').find((b) => b.text() === 'Details');
      expect(details.attributes('aria-expanded')).toBe('false');
      expect(f.find('#entry-details').isVisible()).toBe(false);
      await details.trigger('click');
      expect(f.find('#entry-cover').isVisible()).toBe(true);
    });

    it('when Look up finds nothing, or by hand, Details open for typing', async () => {
      mockSearch({});
      const w = await mountApp();
      let f = await openManual(w);
      await f.find('#entry-title').setValue('Nothing like this');
      await f.findAll('button').find((b) => b.text() === 'Look up').trigger('click');
      await flushPromises();
      expect(f.find('.entry-head').isVisible()).toBe(true);
      expect(f.findAll('.section-toggle').find((b) => b.text() === 'Details').attributes('aria-expanded')).toBe('true');
      expect(f.find('#entry-cover').isVisible()).toBe(true);
      await f.findAll('.form-actions button').find((b) => b.text() === 'Cancel').trigger('click');
      f = await openManual(w);
      expect(f.find('.entry-head').isVisible()).toBe(false);
      await f.find('.by-hand button').trigger('click');
      expect(f.find('.entry-head').isVisible()).toBe(true);
      expect(f.find('#entry-cover').isVisible()).toBe(true);
    });

    it('editing opens on the entry and Your take; the cover opens Details; stars clear; Today / Yesterday', async () => {
      const w = await mountApp();
      await w.findAll('.card').find((c) => c.text().includes('Steppenwolf')).trigger('click');
      const f = w.findAll('.form-panel')[0];
      expect(f.find('.entry-head').text()).toContain('Steppenwolf');
      expect(f.find('#entry-details').isVisible()).toBe(false);
      // Your take is open, and folds from its own toggle.
      const take = f.findAll('.section-toggle').find((b) => b.text() === 'Your take');
      expect(take.attributes('aria-expanded')).toBe('true');
      await take.trigger('click');
      expect(f.find('#entry-take').isVisible()).toBe(false);
      await take.trigger('click');
      await f.find('.eh-cover').trigger('click');
      expect(f.find('#entry-details').isVisible()).toBe(true);
      const stars = f.findAll('.star-pick button');
      await stars[2].trigger('click');
      expect(f.findAll('.star-pick button.on')).toHaveLength(3);
      await stars[2].trigger('click');
      expect(f.findAll('.star-pick button.on')).toHaveLength(0);
      await f.findAll('.date-quick button').find((b) => b.text() === 'Yesterday').trigger('click');
      expect(f.find('#entry-date').element.value).toBe(todayLocalIso(1));
      await f.findAll('.date-quick button').find((b) => b.text() === 'Today').trigger('click');
      expect(f.find('#entry-date').element.value).toBe(todayLocalIso());
    });
  });

  it('the describe tip can be hidden, stays hidden, and the ? brings it back', async () => {
    localStorage.removeItem('describeHintHidden');
    let w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    expect(w.find('#describe-hint').exists()).toBe(true);
    expect(w.find('.hint-open').exists()).toBe(false);
    await w.find('.hint-close').trigger('click');
    expect(w.find('#describe-hint').exists()).toBe(false);
    expect(localStorage.getItem('describeHintHidden')).toBe('1');
    w.unmount();
    w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    expect(w.find('#describe-hint').exists()).toBe(false);
    await w.find('.ai-input-wrap .hint-open').trigger('click');
    expect(w.find('#describe-hint').exists()).toBe(true);
    expect(localStorage.getItem('describeHintHidden')).toBe(null);
    w.unmount();
  });

  it('Describe it: send, preview, Enter again adds', async () => {
    groqAnswer = { intent: 'add', medium: 'film', title: 'Perfect Blue', year: null, creator: 'Satoshi Kon', rating: 4, dateConsumed: '2026-10-01', note: 'anime night', platform: null, url: null };
    const w = await mountApp();
    await w.find('.add-new-btn').trigger('click');
    const input = w.find('#aiInput');
    await input.setValue('Perfect Blue, solid 4');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(w.find('.ai-preview').exists()).toBe(true);
    expect(w.find('.pv-title').text()).toBe('Perfect Blue');
    expect(w.find('.ai-preview').text()).toContain('Satoshi Kon');
    expect(w.find('.ai-preview .status, .status').text()).toBe('No match found for this title.');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    const [, saved] = adapter.calls.at(-1);
    expect(saved).toMatchObject({ medium: 'film', title: 'Perfect Blue', director: 'Satoshi Kon', rating: 4, dateConsumed: '2026-10-01', insights: 'anime night' });
    expect(w.find('.overlay.open').exists()).toBe(false);
  });
});

describe('assistant online', () => {
  it('Describe it online goes through the Supabase proxy, with no key in the browser', async () => {
    groqAnswer = { intent: 'add', medium: 'film', title: 'Perfect Blue', year: null, creator: null, rating: null, dateConsumed: null, note: null, platform: null, url: null };
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.find('.add-new-btn').trigger('click');
    const input = w.find('#aiInput');
    await input.setValue('Perfect Blue');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    const [url, init] = fetch.mock.calls.find(([u]) => u.includes('groq'));
    expect(url).toBe('https://proj.supabase.co/functions/v1/groq');
    expect(init.headers.Authorization).toBe('Bearer user-token');
    expect(init.headers.Authorization).not.toContain('gsk_');
    expect(w.find('.pv-title').text()).toBe('Perfect Blue');
  });

  it('Describe it online: an expired sign-in says so instead of asking for a key', async () => {
    fetch.mockImplementation((url, init) => (url.endsWith('/functions/v1/groq')
      ? Promise.resolve(new Response('{}', { status: 401 }))
      : fakeFetch(url, init)));
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.find('.add-new-btn').trigger('click');
    const input = w.find('#aiInput');
    await input.setValue('Perfect Blue');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(w.text()).toContain('Your sign-in has expired');
    expect(w.text()).not.toContain('API key');
  });

  it('the daily assistant limit says so, in Describe it and in search', async () => {
    const limit = { error: { code: 'daily_limit', message: 'All 50 assistant requests for today are used. They reset at midnight UTC.' } };
    fetch.mockImplementation((url, init) => (url.endsWith('/functions/v1/groq')
      ? Promise.resolve(new Response(JSON.stringify(limit), { status: 429 }))
      : fakeFetch(url, init)));
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.find('.add-new-btn').trigger('click');
    const input = w.find('#aiInput');
    await input.setValue('Perfect Blue');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(w.text()).toContain('All 50 assistant requests for today are used');
    expect(w.text()).not.toContain('Groq rate limit');
    await state.askLibrary('films I rated 4');
    expect(state.ask.status).toContain('All 50 assistant requests for today are used');
  });
});

describe('ask the library', () => {
  it('turns a question into filters and clears them', async () => {
    groqAnswer = { intent: 'find', mediums: ['film', 'series'], text: null, minRating: 4, maxRating: null, consumedFrom: null, consumedTo: null, releasedFrom: 2000, releasedTo: null, sort: 'title_asc' };
    const w = await mountApp();
    const search = w.find('.filter-row input[type=text]');
    await search.setValue('films and shows rated 4+ since 2000');
    await search.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(titles(w)).toEqual(['Paprika', 'Silo']);
    expect(w.findAll('.ask-chip').map((c) => c.text())).toEqual(['films + series', 'rated 4+', 'released 2000 or later', 'sorted: A–Z']);
    expect(w.find('select').element.value).toBe('title_asc');
    await w.findAll('.ask-row button').find((b) => b.text() === 'Clear').trigger('click');
    expect(w.findAll('.card')).toHaveLength(4);
    expect(w.find('select').element.value).toBe('dateConsumed_desc');
    expect(w.find('.ask-row').exists()).toBe(false);
  });
});

describe('adding from the search box', () => {
  it('an add request opens Describe it with the preview, and Enter adds', async () => {
    groqAnswer = {
      library_filter: { intent: 'add', mediums: [], text: null, minRating: null, maxRating: null, consumedFrom: null, consumedTo: null, releasedFrom: null, releasedTo: null, sort: null },
      library_entry: { intent: 'add', medium: 'film', title: 'Dune', year: null, creator: null, rating: 4, dateConsumed: null, note: null, platform: null, url: null },
    };
    const w = await mountApp();
    const search = w.find('.filter-row input[type=text]');
    await search.setValue('just saw dune, 4 stars');
    await search.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(search.element.value).toBe('');
    expect(w.findAll('.card')).toHaveLength(4);
    expect(w.find('.overlay.open').exists()).toBe(true);
    expect(w.find('#aiInput').element.value).toBe('just saw dune, 4 stars');
    expect(w.find('.pv-title').text()).toBe('Dune');
    await w.find('#aiInput').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ medium: 'film', title: 'Dune', rating: 4 });
    expect(w.findAll('.card')).toHaveLength(5);
  });
});

describe('wishlist (#47)', () => {
  const WISH = { ...structuredClone(EXAMPLE[0]), id: 'e_1_wish', title: 'Perfect Blue', year: '1997', rating: 0, dateConsumed: '', insights: 'Sam recommended it', visibility: '', status: 'wishlist', dateAdded: 1800000000000 };
  const WISH2 = { ...WISH, id: 'e_2_wish', title: 'Akira', year: '1988', dateAdded: 1700000000001 };
  const WITH_WISHES = [...EXAMPLE, WISH, WISH2];
  const toList = async (w, label) => { await w.findAll('.list-toggle button').find((b) => b.text() === label).trigger('click'); };
  const saveBtn = (w) => w.findAll('.form-actions button').find((b) => b.text() === 'Save');

  describe('adding something already there', () => {
    const addFilm = async (w, title, { date, rating } = {}) => {
      await w.find('.add-new-btn').trigger('click');
      await w.findAll('.view-tabs button')[1].trigger('click');
      await w.find('.medium-toggle button[data-m=film]').trigger('click');
      await w.find('.title-row input').setValue(title);
      if (date) await w.find('#entry-date').setValue(date);
      if (rating) await w.findAll('.star-pick button')[rating - 1].trigger('click');
      await saveBtn(w).trigger('click');
      await flushPromises();
    };
    const dupButton = (w, text) => w.findAll('.dup-box button').find((b) => b.text() === text);

    it('asks if it was watched again, and changes the date of the entry already there', async () => {
      const w = await mountApp(WITH_WISHES);
      await addFilm(w, 'paprika!', { date: '2026-11-20', rating: 3 });
      expect(adapter.calls).toHaveLength(0);
      expect(w.find('.dup-box').text()).toContain('You watched "Paprika" on 2026-08-10. Watched it again?');
      await dupButton(w, 'Yes, change the date to 2026-11-20').trigger('click');
      await flushPromises();
      expect(adapter.calls).toHaveLength(1);
      expect(adapter.calls[0][1]).toMatchObject({ id: EXAMPLE[0].id, title: 'Paprika', dateConsumed: '2026-11-20', rating: 3, insights: EXAMPLE[0].insights, coverUrl: EXAMPLE[0].coverUrl });
      expect(w.findAll('.card')).toHaveLength(4);
    });

    it('Back returns to the form without saving', async () => {
      const w = await mountApp(WITH_WISHES);
      await addFilm(w, 'Paprika');
      await dupButton(w, 'Back').trigger('click');
      expect(w.find('.dup-box').exists()).toBe(false);
      expect(w.find('.title-row input').element.value).toBe('Paprika');
      expect(adapter.calls).toHaveLength(0);
    });

    it('moves a wish to the library when it is added as watched', async () => {
      const w = await mountApp(WITH_WISHES);
      await addFilm(w, 'Akira', { date: '2026-11-20', rating: 4 });
      expect(w.find('.dup-box').text()).toContain('"Akira" is on your wishlist. Move it to your library?');
      await dupButton(w, 'Move to library').trigger('click');
      await flushPromises();
      expect(adapter.calls).toHaveLength(1);
      expect(adapter.calls[0][1]).toMatchObject({ id: 'e_2_wish', status: 'consumed', dateConsumed: '2026-11-20', rating: 4, insights: 'Sam recommended it', dateAdded: WISH2.dateAdded });
      expect(w.findAll('.card')).toHaveLength(5);
    });

    it('says a wish is already on the wishlist', async () => {
      const w = await mountApp(WITH_WISHES);
      await toList(w, 'Wishlist');
      await addFilm(w, 'Perfect Blue');
      expect(w.find('.dup-box').text()).toContain('"Perfect Blue" is already on your wishlist.');
      await dupButton(w, 'Close').trigger('click');
      expect(adapter.calls).toHaveLength(0);
      expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
    });

    it('offers to wish for something watched before', async () => {
      const w = await mountApp(WITH_WISHES);
      await toList(w, 'Wishlist');
      await addFilm(w, 'Paprika');
      expect(w.find('.dup-box').text()).toContain('You watched "Paprika" on 2026-08-10. Add it to your wishlist again?');
      await dupButton(w, 'Add to wishlist again').trigger('click');
      await flushPromises();
      expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Paprika', status: 'wishlist' });
      expect(adapter.calls.at(-1)[1].id).not.toBe(EXAMPLE[0].id);
      expect(titles(w)).toContain('Paprika');
    });

    it('Done on that wish updates the date of the watched entry and drops the wish', async () => {
      const rewatch = { ...WISH, id: 'e_3_wish', title: 'Paprika', insights: 'On a big screen', dateAdded: 1900000000000 };
      const w = await mountApp([...WITH_WISHES, rewatch]);
      await toList(w, 'Wishlist');
      await w.findAll('.card').find((c) => c.text().includes('Paprika')).find('.done').trigger('click');
      await saveBtn(w).trigger('click');
      await flushPromises();
      await dupButton(w, `Yes, change the date to ${todayLocalIso()}`).trigger('click');
      await flushPromises();
      expect(adapter.calls[0][1]).toMatchObject({ id: EXAMPLE[0].id, dateConsumed: todayLocalIso(), rating: EXAMPLE[0].rating, insights: `${EXAMPLE[0].insights}\n\nOn a big screen` });
      expect(adapter.calls[1]).toEqual(['delete', 'e_3_wish', 6]);
      expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
    });
  });

  it('the toggle switches lists, with counts, sorts and filters per list', async () => {
    const w = await mountApp(WITH_WISHES);
    expect(w.find('.filter-row .list-toggle').exists()).toBe(true);
    expect(titles(w)).toEqual(['In Rainbows', 'Paprika', 'Silo', 'Steppenwolf']);
    expect(tagCounts(w)).toEqual(['1', '1', '1', '1']);
    await w.find('.tag-check.film').trigger('click');
    await toList(w, 'Wishlist');
    // Newest wish first; the consumed list's type filter stays behind.
    expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
    expect(tagCounts(w)).toEqual(['0', '2', '0', '0']);
    expect(w.find('.card .stars').exists()).toBe(false);
    expect(w.findAll('.card .done')).toHaveLength(2);
    expect(w.findAll('.filter-bar option').map((o) => o.element.value)).toEqual(['dateAdded_desc', 'year_desc', 'title_asc']);
    await w.find('.filter-bar select').setValue('title_asc');
    expect(titles(w)).toEqual(['Akira', 'Perfect Blue']);
    await toList(w, 'Consumed');
    expect(titles(w)).toEqual(['Paprika']);
    expect(w.find('.filter-bar select').element.value).toBe('dateConsumed_desc');
    await toList(w, 'Wishlist');
    expect(titles(w)).toEqual(['Akira', 'Perfect Blue']);
  });

  it('a sideways swipe switches lists; a scroll, a slow drag or a swipe from a field does not', async () => {
    const w = await mountApp(WITH_WISHES);
    const lib = w.find('.library');
    const swipe = async (x0, x1, { y1 = 300, target = lib } = {}) => {
      await target.trigger('touchstart', { touches: [{ clientX: x0, clientY: 300 }] });
      await lib.trigger('touchend', { changedTouches: [{ clientX: x1, clientY: y1 }] });
    };
    await swipe(400, 300, { y1: 500 }); // mostly vertical: a scroll
    expect(titles(w)).toEqual(['In Rainbows', 'Paprika', 'Silo', 'Steppenwolf']);
    await swipe(400, 300, { target: w.find('.filter-bar input[type=text]') });
    expect(titles(w)).toEqual(['In Rainbows', 'Paprika', 'Silo', 'Steppenwolf']);
    // A drag that follows the finger but is let go early springs back.
    await lib.trigger('touchstart', { touches: [{ clientX: 400, clientY: 300 }] });
    await lib.trigger('touchmove', { touches: [{ clientX: 385, clientY: 302 }] });
    expect(w.find('.list-toggle').classes()).toContain('dragging');
    expect(Number(w.find('.list-toggle').element.style.getPropertyValue('--pill'))).toBeGreaterThan(0);
    await lib.trigger('touchend', { changedTouches: [{ clientX: 385, clientY: 302 }] });
    expect(w.find('.list-toggle').classes()).not.toContain('dragging');
    expect(w.find('.list-toggle').element.style.getPropertyValue('--pill')).toBe('0');
    expect(w.find('.list-toggle .active').text()).toBe('Consumed');
    await swipe(400, 300);
    expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
    expect(w.find('.list-toggle .active').text()).toBe('Wishlist');
    await swipe(300, 400);
    expect(w.find('.list-toggle .active').text()).toBe('Consumed');
  });

  it('the sort icon follows the selected sort', async () => {
    const w = await mountApp(EXAMPLE);
    expect(w.find('.sort-pick').attributes('data-sort')).toBe('dateConsumed_desc');
    await w.find('.filter-bar select').setValue('rating_desc');
    expect(w.find('.sort-pick').attributes('data-sort')).toBe('rating_desc');
    expect(w.find('.sort-pick .sort-icon path').exists()).toBe(true);
  });

  it('only consumed cards get a share button', async () => {
    const w = await mountApp(WITH_WISHES, 'ok', 'supabase');
    expect(w.findAll('.card .share')).toHaveLength(4);
    await toList(w, 'Wishlist');
    expect(w.findAll('.card .done')).toHaveLength(2);
    expect(w.find('.card .share').exists()).toBe(false);
  });

  it('adding on the wishlist saves a private wish with no rating or date', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await toList(w, 'Wishlist');
    expect(w.find('.empty').text()).toContain('Nothing on your wishlist yet');
    await w.find('.add-new-btn').trigger('click');
    expect(w.find('.form-panel h2').text()).toBe('Add to wishlist');
    await w.findAll('.view-tabs button')[1].trigger('click');
    expect(w.find('.status-toggle button[aria-pressed=true]').text()).toBe('Wishlist');
    expect(w.find('.star-pick').exists()).toBe(false);
    expect(w.find('.visibility-field').exists()).toBe(false);
    expect(w.find('.form-panel').text()).toContain('Only you can see your wishlist.');
    await w.find('.title-row input').setValue('Dune');
    await saveBtn(w).trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Dune', status: 'wishlist', rating: 0, dateConsumed: '', visibility: '' });
    expect(titles(w)).toEqual(['Dune']);
    await toList(w, 'Consumed');
    expect(w.findAll('.card')).toHaveLength(4);
  });

  it('Done moves a wish to Consumed in place, dated today, with a rating', async () => {
    const w = await mountApp(WITH_WISHES);
    await toList(w, 'Wishlist');
    await w.findAll('.card')[0].find('.done').trigger('click');
    expect(w.find('.form-panel h2').text()).toBe('Done? Rate it');
    expect(w.find('input[type=date]').element.value).toBe(todayLocalIso());
    expect(w.find('.status-toggle').exists()).toBe(false);
    await w.findAll('.star-pick button')[4].trigger('click');
    await saveBtn(w).trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ id: 'e_1_wish', status: 'consumed', rating: 5, dateConsumed: todayLocalIso(), insights: 'Sam recommended it', coverUrl: WISH.coverUrl, dateAdded: WISH.dateAdded });
    expect(titles(w)).toEqual(['Akira']);
    await toList(w, 'Consumed');
    expect(titles(w)[0]).toBe('Perfect Blue');
  });

  it('Cancel on Done leaves it a wish', async () => {
    const w = await mountApp(WITH_WISHES);
    await toList(w, 'Wishlist');
    await w.findAll('.card')[0].find('.done').trigger('click');
    await w.findAll('.form-actions button').find((b) => b.text() === 'Cancel').trigger('click');
    expect(adapter.calls).toHaveLength(0);
    expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
  });

  it('switching to Wishlist turns an entry into a wish and drops its rating, date and level', async () => {
    const w = await mountApp(EXAMPLE, 'ok', 'supabase');
    await w.findAll('.card').find((c) => c.text().includes('Steppenwolf')).trigger('click');
    await w.findAll('.status-toggle button').find((b) => b.text() === 'Wishlist').trigger('click');
    await saveBtn(w).trigger('click');
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Steppenwolf', status: 'wishlist', rating: 0, dateConsumed: '', visibility: '' });
    expect(w.findAll('.card')).toHaveLength(3);
  });

  it('"want to watch Dune" from the search box lands on the wishlist', async () => {
    groqAnswer = {
      library_filter: { intent: 'add', mediums: [], text: null, minRating: null, maxRating: null, consumedFrom: null, consumedTo: null, releasedFrom: null, releasedTo: null, sort: null },
      library_entry: { intent: 'add', medium: 'film', title: 'Dune', year: null, creator: null, rating: null, dateConsumed: null, note: null, platform: null, url: null, status: 'wishlist' },
    };
    const w = await mountApp();
    const search = w.find('.filter-row input[type=text]');
    await search.setValue('want to watch dune');
    await search.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(w.find('.ai-preview').text()).toContain('On your wishlist');
    expect(w.findAll('.pv-actions button').map((b) => b.text())).toContain('Add to wishlist');
    await w.find('#aiInput').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Dune', status: 'wishlist', rating: 0 });
    expect(w.findAll('.card')).toHaveLength(4);
  });

  it('Describe it on the wishlist adds a wish when the message does not say', async () => {
    groqAnswer = { intent: 'add', medium: 'film', title: 'Dune', year: null, creator: null, rating: null, dateConsumed: null, note: null, platform: null, url: null, status: null };
    const w = await mountApp();
    await toList(w, 'Wishlist');
    await w.find('.add-new-btn').trigger('click');
    await w.find('#aiInput').setValue('dune');
    await w.find('#aiInput').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    await w.find('#aiInput').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(adapter.calls.at(-1)[1]).toMatchObject({ title: 'Dune', status: 'wishlist' });
  });

  it('asking on the wishlist ignores ratings and dates finished', async () => {
    groqAnswer = { intent: 'find', mediums: ['film'], text: null, minRating: 4, maxRating: null, consumedFrom: '2026-01-01', consumedTo: '2026-12-31', releasedFrom: null, releasedTo: null, sort: 'rating_desc' };
    const w = await mountApp(WITH_WISHES);
    await toList(w, 'Wishlist');
    const search = w.find('.filter-row input[type=text]');
    await search.setValue('good films this year');
    await search.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(titles(w)).toEqual(['Perfect Blue', 'Akira']);
    expect(w.find('.ask-chips').text()).toBe('films');
  });
});

describe('export / import', () => {
  it('merges only entries with new ids', async () => {
    const w = await mountApp();
    await w.find('.icon-btn').trigger('click');
    await w.findAll('.popover button').find((b) => b.text() === 'Export / Import JSON').trigger('click');
    const extra = { ...EXAMPLE[0], id: 'e_new', title: 'New one' };
    await w.find('textarea[placeholder^="Paste"]').setValue(JSON.stringify([EXAMPLE[0], extra]));
    await w.findAll('button').find((b) => b.text() === 'Merge (add missing only)').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('Merged — added 1 new entry.');
    expect(w.findAll('.card')).toHaveLength(5);
    expect(adapter.calls.at(-1)).toEqual(['replaceAll', 5]);
  });
});

describe('large libraries load progressively', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const many = (n) => Array.from({ length: n }, (_, i) => ({ ...EXAMPLE[0], id: `e_${i}_x`, title: `Film ${String(i).padStart(2, '0')}`, dateAdded: 1700000000000 + i }));

  it('renders a page of cards, then the next page as the end comes into view; a list switch starts over', async () => {
    const observers = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb) { this.cb = cb; this.els = new Set(); observers.push(this); }
      observe(el) { this.els.add(el); }
      unobserve(el) { this.els.delete(el); }
      disconnect() { this.els.clear(); }
    });
    const w = await mountApp(many(30));
    expect(w.findAll('.card')).toHaveLength(24);
    const live = observers.find((o) => o.els.size);
    live.cb([{ isIntersecting: true }]);
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(30);
    expect(w.find('.grid-more').exists()).toBe(false);
    state.setList('wishlist');
    await flushPromises();
    state.setList('consumed');
    await flushPromises();
    expect(w.findAll('.card')).toHaveLength(24);
  });

  it('shows placeholder cards while the library is loading', async () => {
    const w = await mountApp(EXAMPLE, 'checking');
    expect(w.find('.grid.skeleton').attributes('role')).toBe('status');
    expect(w.findAll('.card.skel').length).toBeGreaterThan(0);
  });

  it('a cover fades in once loaded, and a broken cover falls back to the title placeholder', async () => {
    const w = await mountApp(many(2));
    const [a, b] = w.findAll('.card');
    expect(a.find('.cover').classes()).toContain('loading');
    await a.find('img').trigger('load');
    expect(a.find('img').classes()).toContain('loaded');
    expect(a.find('.cover').classes()).not.toContain('loading');
    await b.find('img').trigger('error');
    expect(b.find('img').exists()).toBe(false);
    expect(b.find('.ph').text()).toContain('Film');
  });
});
