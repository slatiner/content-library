<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { entries, connection, initStorage, connectStorage, reconnectStorage, signOut, redeemInvite, openShared, filters, ask, deleteEntry, onAddRequest, list, setList, friendView, friendEntries, openFriend, closeFriend, refreshFriendRequests, refreshAccessRequests, social } from './state.js';
import { countByMedium, filterAndSort, levelOf, inList, isWish } from './lib/entries.js';
import FilterBar from './components/FilterBar.vue';
import SettingsMenu from './components/SettingsMenu.vue';
import EntryCard from './components/EntryCard.vue';
import EntryDialog from './components/EntryDialog.vue';
import BackupDialog from './components/BackupDialog.vue';
import DiagnosticsDialog from './components/DiagnosticsDialog.vue';
import InviteDialog from './components/InviteDialog.vue';
import SharingDialog from './components/SharingDialog.vue';
import FriendsDialog from './components/FriendsDialog.vue';
import AccountDialog from './components/AccountDialog.vue';
import SharedItem from './components/SharedItem.vue';
import GoogleButton from './components/GoogleButton.vue';
import { useScrollChrome } from './lib/scrollChrome.js';
import { swipeHandlers } from './lib/swipe.js';
import { useProgressive } from './lib/progressive.js';

// Phones: swipe left for the Wishlist, right for Consumed (the toggle's order).
// The grid stays put; the toggle's highlight follows the finger, and on release
// the grid fades to the other list (or the highlight springs back).
const DRAG_FULL = 140; // px of drag that moves the highlight all the way across
const listDrag = ref(0);
const swipe = swipeHandlers({
  move(dx) { listDrag.value = Math.max(-1, Math.min(1, -dx / DRAG_FULL)); },
  end(dir, dx) {
    listDrag.value = 0;
    if (dir) setList(dx < 0 ? 'wishlist' : 'consumed');
  },
});
const libGrid = ref(null);
// Any list change (swipe or toggle) fades the new grid in.
watch(list, async () => {
  await nextTick();
  const el = libGrid.value?.$el;
  if (!el?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
});

// Consumed or Wishlist (#47): the filter counts and grid show the current list only.
// A friend's library (#35) replaces the grid while it's open; it has no wishlist.
const listed = computed(() => friendView.value ? friendEntries.value : entries.value.filter(inList(list.value)));
const counts = computed(() => countByMedium(listed.value));
const visible = computed(() => filterAndSort(listed.value, filters, ask.criteria));
// Large libraries render a page of cards at a time as you scroll.
const { shown, more, sentinel } = useProgressive(visible, () => [list.value, filters, ask.criteria]);

// 'unsupported' still shows the library, so Export / Import can be used by hand.
// While the library loads, a grid of grey placeholder cards holds its place.
const showLoading = computed(() => connection.state === 'checking');
const showMain = computed(() => connection.state === 'ok' || connection.state === 'unsupported');
const showFriend = computed(() => showMain.value && !!friendView.value);
const showSetup = computed(() => connection.state === 'none');
const showSignIn = computed(() => connection.state === 'signedOut');
const showRedeem = computed(() => connection.state === 'needsInvite');
const showShared = computed(() => connection.state === 'shared');
const isOnline = computed(() => connection.kind === 'supabase');
// Badges only online, where levels mean something.
// Wishes are always private, so they carry no badge.
const levelFor = (e) => (isOnline.value && !isWish(e) ? levelOf(e, connection.profile?.defaultVisibility) : '');
const isFile = computed(() => connection.kind === 'file');
const dot = computed(() => (connection.state === 'warn' || connection.state === 'unsupported') ? 'warn' : '');

const dialog = ref(null);
const backupOpen = ref(false);
const diagOpen = ref(false);
const inviteOpen = ref(false);
const sharingOpen = ref(false);
const friendsOpen = ref(false);
const accountOpen = ref(false);
const headerEl = ref(null);
const { compact, tucked } = useScrollChrome(headerEl);

// An invite link (?invite=CODE) is kept across the Google sign-in round trip,
// which returns to the page without the query.
const PENDING = 'pendingInvite';
function pendingInvite() {
  const fromUrl = new URLSearchParams(window.location.search).get('invite');
  try {
    if (fromUrl) {
      localStorage.setItem(PENDING, fromUrl);
      history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
    return fromUrl || localStorage.getItem(PENDING) || '';
  } catch { return fromUrl || ''; }
}
const inviteCode = ref(pendingInvite());
const redeemError = ref('');
const redeeming = ref(false);
async function redeem() {
  if (!inviteCode.value.trim() || redeeming.value) return;
  redeeming.value = true;
  redeemError.value = '';
  try {
    await redeemInvite(inviteCode.value.trim());
    try { localStorage.removeItem(PENDING); } catch { /* storage unavailable */ }
  } catch (e) { redeemError.value = e.message; }
  finally { redeeming.value = false; }
}

// A friend link (?friend=TOKEN) is kept across the sign-in and invite steps, then
// the Friends dialog opens to ask whether to send the request.
const PENDING_FRIEND = 'pendingFriend';
function pendingFriendToken() {
  const fromUrl = new URLSearchParams(window.location.search).get('friend');
  try {
    if (fromUrl) {
      localStorage.setItem(PENDING_FRIEND, fromUrl);
      history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
    return fromUrl || localStorage.getItem(PENDING_FRIEND) || '';
  } catch { return fromUrl || ''; }
}
const friendToken = ref(pendingFriendToken());
function friendLinkHandled() {
  friendToken.value = '';
  try { localStorage.removeItem(PENDING_FRIEND); } catch { /* storage unavailable */ }
}
async function viewFriend(f) {
  try { await openFriend(f); window.scrollTo?.(0, 0); }
  catch (e) { alert(e.message); }
}
// Once signed in as a member: ask about a friend link, and count requests waiting.
watch(() => [connection.state, connection.kind], ([s, kind]) => {
  if (s !== 'ok' || kind !== 'supabase') return;
  refreshFriendRequests();
  refreshAccessRequests();
  if (friendToken.value) friendsOpen.value = true;
}, { immediate: true });

onAddRequest((text) => dialog.value.describe(text));
// A share link (?share=TOKEN) opens that read-only view instead of the user's own
// library. Google sign-in returns to the page without the query, so the token
// waits in this tab's sessionStorage and goes back into the address bar after.
const PENDING_SHARE = 'pendingShare';
function takeShareToken() {
  const fromUrl = new URLSearchParams(window.location.search).get('share');
  if (fromUrl) return { token: fromUrl, restore: false };
  try {
    const token = sessionStorage.getItem(PENDING_SHARE) || '';
    sessionStorage.removeItem(PENDING_SHARE);
    return { token, restore: !!token };
  } catch { return { token: '', restore: false }; }
}
const share = takeShareToken();
function signInFromShared() {
  try { sessionStorage.setItem(PENDING_SHARE, share.token); } catch { /* comes back to the library instead */ }
  connectStorage();
}
onMounted(async () => {
  if (!share.token) return initStorage();
  await openShared(share.token);
  // After the sign-in round trip, once supabase-js has read its code from the URL.
  if (share.restore) history.replaceState(null, '', `${window.location.pathname}?share=${encodeURIComponent(share.token)}`);
});
</script>

<template>
  <div class="wrap">
    <header ref="headerEl" class="top" :class="{ compact }">
      <h1 class="logo">
        <svg viewBox="0 0 276 64" role="img" aria-label="media.json">
          <rect x="8" y="16" width="11" height="40" rx="3" fill="#3f5484"/>
          <rect x="21" y="8" width="11" height="48" rx="3" fill="#a8503a"/>
          <rect x="34" y="20" width="11" height="36" rx="3" fill="#3f6b4f"/>
          <rect x="47" y="12" width="11" height="44" rx="3" fill="#6b4c8a"/>
          <g fill="#fff" fill-opacity="0.45">
            <rect x="11" y="22" width="5" height="2" rx="1"/>
            <rect x="24" y="14" width="5" height="2" rx="1"/>
            <rect x="37" y="26" width="5" height="2" rx="1"/>
            <rect x="50" y="18" width="5" height="2" rx="1"/>
          </g>
          <rect x="4" y="58" width="56" height="3" rx="1.5" fill="currentColor"/>
          <text x="74" y="46" fill="currentColor">media.json</text>
        </svg>
      </h1>
      <div class="header-right">
        <button v-if="showMain" class="add-new-btn" @click="dialog.open(null)">+ Add new</button>
      </div>
      <SettingsMenu v-if="showMain" :can-change-folder="isFile" :can-share="isOnline" :pending-friends="social.pending" :pending-access="social.access" :can-invite="!!connection.profile?.isAdmin"
        :account="connection.state === 'ok' ? connection.account : ''" :profile="connection.profile"
        @change-folder="connectStorage" @sharing="sharingOpen = true" @friends="friendsOpen = true" @invite="inviteOpen = true" @diagnose="diagOpen = true" @backup="backupOpen = true" @account="accountOpen = true" @sign-out="signOut" />
    </header>

    <div v-if="connection.state !== 'ok'" class="filebar" :class="{ plain: connection.state === 'checking' }">
      <span class="dot" :class="dot"></span>
      <span>{{ connection.text }}</span>
      <span style="flex:1;"></span>
      <template v-if="connection.state === 'warn' && isFile">
        <button class="btn ghost small" @click="reconnectStorage">Reconnect</button>
        <button class="btn ghost small" @click="connectStorage">Change folder</button>
      </template>
      <template v-else-if="connection.state === 'warn'">
        <button class="btn ghost small" @click="reconnectStorage">Retry</button>
        <button v-if="connection.account" class="btn ghost small" @click="signOut">Sign out</button>
        <button v-else class="btn ghost small" @click="connectStorage">Sign in again</button>
      </template>
    </div>

    <div v-if="showLoading" class="grid skeleton" role="status" aria-label="Loading your library">
      <div v-for="i in 12" :key="i" class="card skel" aria-hidden="true">
        <div class="cover"></div>
        <div class="info"><div class="skel-line"></div><div class="skel-line short"></div></div>
      </div>
    </div>

    <div v-if="showSetup" class="setup">
      <p>No folder connected yet. Pick the folder where you keep your data (for example this project's folder) — the app will create/use a file called <code>media-archive-data.json</code> inside it automatically from now on, no browsing to find it each time. Brave/Chrome will still ask you to reconnect on each new launch — that's the browser's own security check, not something I can skip.</p>
      <button class="btn" @click="connectStorage">Connect folder</button>
    </div>

    <div v-if="showSignIn" class="setup bare">
      <p v-if="inviteCode">You've been invited. Sign in with Google to accept, and your code will be filled in.</p>
      <p v-else-if="friendToken">You've been sent a friend link. Sign in with Google to answer it. New here? You'll need an invite code first.</p>
      <p v-else>Your library is stored in your account. Sign in with Google to see it. New here? You'll need an invite code.</p>
      <GoogleButton @click="connectStorage" />
      <p class="setup-foot"><a href="privacy.html" target="_blank" rel="noopener">Privacy policy</a></p>
    </div>

    <form v-if="showRedeem" class="setup redeem" @submit.prevent="redeem">
      <p>Signed in as {{ connection.account }}. This app is invite-only for now: enter the code you were given.</p>
      <div class="redeem-row">
        <input v-model="inviteCode" class="mono" placeholder="XXXX-XXXX-XXXX" aria-label="Invite code" autocomplete="off">
        <button class="btn" type="submit" :disabled="redeeming || !inviteCode.trim()">Join</button>
      </div>
      <p v-if="redeemError" class="redeem-error">{{ redeemError }}</p>
      <button class="btn ghost small" type="button" @click="signOut">Sign out</button>
      <p class="setup-foot"><a href="privacy.html" target="_blank" rel="noopener">Privacy policy</a> · <button class="link-btn" type="button" @click="accountOpen = true">Delete this account</button></p>
    </form>

    <SharedItem v-if="showShared && entries.length === 1" :entry="entries[0]" @sign-in="signInFromShared" />
    <div v-else-if="showShared && entries.length" class="shared-view">
      <FilterBar :counts="counts" :class="{ tucked }" />
      <TransitionGroup name="card" tag="div" class="grid">
        <EntryCard v-for="e in shown" :key="e.id" :entry="e" readonly />
      </TransitionGroup>
      <div v-if="more" ref="sentinel" class="grid-more" aria-hidden="true"></div>
      <div v-if="!visible.length" class="empty">No matches.</div>
    </div>

    <div v-if="showFriend" class="shared-view">
      <div class="friend-bar">
        <span>{{ friendView.name || 'A friend' }}'s library, as they share it with friends</span>
        <button class="btn ghost small" @click="closeFriend">Back to my library</button>
      </div>
      <FilterBar :counts="counts" :class="{ tucked }" />
      <TransitionGroup name="card" tag="div" class="grid">
        <EntryCard v-for="e in shown" :key="e.id" :entry="e" readonly />
      </TransitionGroup>
      <div v-if="more" ref="sentinel" class="grid-more" aria-hidden="true"></div>
      <div v-if="!visible.length" class="empty">{{ listed.length ? 'No matches.' : 'Nothing shared with you yet.' }}</div>
    </div>

    <div v-if="showMain && !showFriend" class="library" @touchstart.passive="swipe.touchstart" @touchmove.passive="swipe.touchmove" @touchend.passive="swipe.touchend" @touchcancel.passive="swipe.touchcancel">
      <FilterBar with-lists :counts="counts" :drag="listDrag" :class="{ tucked }" />
      <!-- Keyed by list, so a switch swaps the whole grid instead of fading cards one by one. -->
      <TransitionGroup ref="libGrid" :key="list" name="card" tag="div" class="grid">
        <EntryCard v-for="e in shown" :key="e.id" :entry="e" :level="levelFor(e)" :shareable="isOnline" @open="dialog.open(e)" @done="dialog.open(e, { done: true })" @delete="deleteEntry(e.id)" />
      </TransitionGroup>
      <div v-if="more" ref="sentinel" class="grid-more" aria-hidden="true"></div>
      <div v-if="!visible.length" class="empty">
        {{ listed.length
          ? (list === 'wishlist'
            ? 'No matches. Press Enter in the search box to ask in plain language, for example "films from the 90s".'
            : 'No matches. Press Enter in the search box to ask in plain language, for example "films I rated 4 or higher this year".')
          : (list === 'wishlist'
            ? 'Nothing on your wishlist yet. Add something you want to watch, read or listen to. Only you can see it.'
            : 'Nothing here yet. Add your first entry.') }}
      </div>
    </div>
  </div>

  <EntryDialog ref="dialog" />
  <BackupDialog v-model:open="backupOpen" />
  <DiagnosticsDialog v-model:open="diagOpen" />
  <InviteDialog v-model:open="inviteOpen" />
  <SharingDialog v-model:open="sharingOpen" />
  <FriendsDialog v-model:open="friendsOpen" :link-token="friendToken" @handled="friendLinkHandled" @view="viewFriend" />
  <AccountDialog v-model:open="accountOpen" />
</template>
