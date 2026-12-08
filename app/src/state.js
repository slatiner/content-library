// App state shared by the components (Vue's built-in reactivity; no Pinia).
import { reactive, ref } from 'vue';
import { MEDIA, SORT_ON_WISHLIST, asWish, uid } from './lib/entries.js';
import { createFileStorage, createSupabaseStorage } from './lib/storage/index.js';
import { STORAGE, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SHARE_PREVIEW_URL } from './config.js';
import { llmJson, FIND_TASK, normalizeFind, askChipsFor } from './lib/llm.js';

export const entries = ref([]);
export const connection = reactive({ state: 'checking', text: 'Loading…', account: '', profile: null, kind: STORAGE });

// profile: { name, avatarUrl, isAdmin, defaultVisibility } from the sign-in provider, when there is one.
export function setConnection(state, text, account = '', profile = null) {
  connection.state = state; connection.text = text; connection.account = account; connection.profile = profile;
}

let storage = STORAGE === 'file'
  ? createFileStorage(setConnection)
  : createSupabaseStorage(setConnection, { url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY });
// Tests swap in a fake adapter.
export function useStorage(adapter) { storage = adapter; connection.kind = adapter.kind; }

function loaded(list) { if (list) entries.value = list; }
export const initStorage = async () => loaded(await storage.init());
export const connectStorage = async () => loaded(await storage.connect());
export const reconnectStorage = async () => loaded(await storage.reconnect());
export async function signOut() {
  await storage.signOut();
  entries.value = [];
  closeFriend();
  social.pending = 0;
  social.access = 0;
  clearAsk();
}

// Invites (#28). redeemInvite throws a message to show next to the code field.
export const redeemInvite = async (code) => loaded(await storage.redeemInvite(code));
export const createInvite = () => storage.createInvite();
export const listInvites = () => storage.listInvites();

// Sharing (#20).
export const setDefaultVisibility = (level) => storage.setDefaultVisibility(level);
export const shareLink = (entryId = null) => storage.shareLink(entryId);
export const listShareLinks = () => storage.listShareLinks();
export const revokeShareLink = (token) => storage.revokeShareLink(token);
export const shareUrl = (token) => SHARE_PREVIEW_URL
  ? `${SHARE_PREVIEW_URL.replace(/\/$/, '')}/s/${token}`
  : `${window.location.origin}${window.location.pathname}?share=${token}`;

// Friends (#34, #35). A member's friend link opens as ?friend=TOKEN; the
// request needs their say-so, so nothing is shared until they accept.
// pending: friend requests waiting for you; access: sign-up requests waiting for an admin.
export const social = reactive({ pending: 0, access: 0 });
export const friendLink = () => storage.friendLink();
export const resetFriendLink = () => storage.resetFriendLink();
export const friendLinkUrl = (token) => `${window.location.origin}${window.location.pathname}?friend=${token}`;
export const friendLinkOwner = (token) => storage.friendLinkOwner(token);
export const requestFriend = (token) => storage.requestFriend(token);
export const listFriends = () => storage.friends();
export const removeFriend = (userId) => storage.removeFriend(userId);
export const listFriendRequests = () => storage.friendRequests();
// Updates the count shown on the menu. Never throws: the badge just stays at 0.
export async function refreshFriendRequests() {
  try { social.pending = (await storage.friendRequests()).length; } catch { social.pending = 0; }
}
// Admins only: the count of people asking for an invite code. Never throws.
export async function refreshAccessRequests() {
  if (!connection.profile?.isAdmin) { social.access = 0; return; }
  try { social.access = (await storage.listAccessRequests()).length; } catch { social.access = 0; }
}
export async function respondFriendRequest(userId, accept) {
  await storage.respondFriendRequest(userId, accept);
  await refreshFriendRequests();
}

// Looking at a friend's library, read-only: friendView is { userId, name } while
// it is open, and friendEntries holds what they share with friends.
export const friendView = ref(null);
export const friendEntries = ref([]);
export async function openFriend(friend) {
  const list = await storage.friendEntries(friend.userId);
  clearAsk();
  friendEntries.value = list;
  friendView.value = { userId: friend.userId, name: friend.name };
}
export function closeFriend() {
  if (!friendView.value) return;
  friendView.value = null;
  friendEntries.value = [];
  clearAsk();
}

// Your data (#29).
export const exportAccount = () => storage.exportAccount();
export async function deleteAccount() {
  await storage.deleteAccount();
  entries.value = [];
  clearAsk();
}

// Viewing someone's share link (?share=TOKEN): read-only, works signed out.
// One item shows as a page of its own; viewer says who is looking (storage.viewer())
// and mine whether they already have that title ('consumed' | 'wishlist' | '').
export const shared = reactive({ owner: '', viewer: null, mine: '' });
export async function openShared(token) {
  try {
    const r = await storage.sharedByLink(token);
    if (!r) { setConnection('shared', 'This link has been revoked or doesn\'t exist.'); return; }
    shared.owner = r.ownerName;
    entries.value = r.entries;
    setConnection('shared', r.ownerName ? `Shared by ${r.ownerName}` : 'Shared with you');
  } catch (e) {
    setConnection('shared', `${e.message}. Check your connection and reload.`);
    return;
  }
  await refreshViewer();
}

async function refreshViewer() {
  try {
    shared.viewer = await storage.viewer();
    const item = entries.value.length === 1 ? entries.value[0] : null;
    shared.mine = item && shared.viewer.state === 'member' ? await storage.ownStatusOf(item.medium, item.title, item.wikidataId) : '';
  } catch (e) {
    // The item still shows; only the save options are missing.
    shared.viewer = { state: 'error', text: e.message };
  }
}

// A copy of the shared item on the viewer's wishlist, with their own note.
// Not added to `entries`, which holds the shared view.
export async function saveSharedToWishlist(item, note) {
  const wish = asWish({ ...item, id: uid(), dateAdded: Date.now(), insights: (note || '').trim() });
  await storage.saveEntry(wish, []);
  shared.mine = 'wishlist';
}

export async function joinFromShared(code) {
  await storage.joinWithCode(code);
  await refreshViewer();
}

export async function requestAccess(message) {
  await storage.requestAccess(message);
  await refreshViewer();
}
export const listAccessRequests = () => storage.listAccessRequests();
export const dismissAccessRequest = (userId) => storage.dismissAccessRequest(userId);

// Create or update. Keeps fields the form doesn't know about (e.g. external ids).
// If storing fails, the page goes back to what's stored and the error is thrown.
export async function saveEntry(entry) {
  const i = entries.value.findIndex((e) => e.id === entry.id);
  const before = i >= 0 ? entries.value[i] : null;
  if (i >= 0) entries.value[i] = { ...before, ...entry };
  else entries.value.push(entry);
  const saved = i >= 0 ? entries.value[i] : entry;
  try {
    await storage.saveEntry(saved, entries.value);
  } catch (e) {
    const j = entries.value.indexOf(saved);
    if (j >= 0) { if (before) entries.value[j] = before; else entries.value.splice(j, 1); }
    throw e;
  }
}

export function deleteEntry(id) {
  const entry = entries.value.find((e) => e.id === id);
  const label = entry ? `"${entry.title}"` : 'this entry';
  if (!confirm(`Delete ${label}? This can't be undone.`)) return;
  removeEntry(id).catch((e) => alert(`Couldn't delete ${label}: ${(e && e.message) || e}`));
}

// Delete without asking. If storing fails, the entry comes back and the error is thrown.
export async function removeEntry(id) {
  const i = entries.value.findIndex((e) => e.id === id);
  const entry = entries.value[i];
  entries.value = entries.value.filter((e) => e.id !== id);
  try {
    await storage.deleteEntry(id, entries.value);
  } catch (e) {
    if (entry && !entries.value.some((x) => x.id === id)) entries.value.splice(Math.min(i, entries.value.length), 0, entry);
    throw e;
  }
}

// Export/Import: returns how many were added.
export async function mergeEntries(incoming) {
  const existingIds = new Set(entries.value.map((e) => e.id));
  let added = 0;
  incoming.forEach((e) => { if (e && e.id && !existingIds.has(e.id)) { entries.value.push(e); added++; } });
  await storage.replaceAll(entries.value);
  return added;
}
export async function replaceEntries(incoming) {
  entries.value = incoming;
  await storage.replaceAll(entries.value);
}

// ---- Groq key: secrets.json in the data folder, then a key pasted into this browser ----
let groqKey = null;
export async function ensureGroqKey() {
  // Online, the assistant goes through the Supabase proxy; no key in the browser.
  if (storage.llmEndpoint) return storage.llmEndpoint();
  if (groqKey) return groqKey;
  const s = await storage.readSecrets();
  const k = s && s.groq && typeof s.groq.apiKey === 'string' ? s.groq.apiKey.trim() : '';
  if (k) { groqKey = k; return k; }
  try {
    const stored = (localStorage.getItem('groqApiKey') || '').trim();
    if (stored) { groqKey = stored; return stored; }
  } catch { /* storage unavailable */ }
  return null;
}
export function forgetGroqKey() { groqKey = null; }
// Returns true if the key was also stored in this browser.
export function setGroqKey(k) {
  groqKey = k;
  try { localStorage.setItem('groqApiKey', k); return true; } catch { return false; }
}

// ---- Library filters (the controls above the grid) ----
export const filters = reactive({
  search: '',
  dateFrom: '',
  dateTo: '',
  sortBy: 'dateConsumed_desc',
  mediums: [...MEDIA],
});

// ---- Consumed / Wishlist (#47). Each list keeps its own filters and sort. ----
export const list = ref('consumed');
const savedFilters = {
  wishlist: { search: '', dateFrom: '', dateTo: '', sortBy: 'dateAdded_desc', mediums: [...MEDIA] },
};
export function setList(l) {
  if (l === list.value) return;
  // A plain-language search belongs to the list it was asked on.
  if (ask.criteria !== null || ask.status) clearAsk();
  savedFilters[list.value] = { ...filters, mediums: [...filters.mediums] };
  const next = savedFilters[l];
  Object.assign(filters, { ...next, mediums: [...next.mediums] });
  list.value = l;
}

// ---- Ask the library: plain-language search ----
// Press Enter in the search box to turn a question into filters. Type, medium, date range, sort and text
// reuse the existing controls; rating and release-year have no controls of their own, so they live in criteria.
export const ask = reactive({ criteria: null, status: '', chips: [], busy: false });
let askPrevSort = null;

// The search box can also add: App registers a handler that opens the Add dialog.
let addHandler = null;
export function onAddRequest(fn) { addHandler = fn; }

function setAsk(status, chips) { ask.status = status || ''; ask.chips = chips || []; }

function applyFind(f, question) {
  // Wishes have no rating or date consumed.
  if (list.value === 'wishlist') {
    f = { ...f, minRating: null, maxRating: null, consumedFrom: '', consumedTo: '', sort: SORT_ON_WISHLIST.includes(f.sort) ? f.sort : null };
  }
  filters.mediums = f.mediums.length ? [...f.mediums] : [...MEDIA];
  filters.dateFrom = f.consumedFrom || '';
  filters.dateTo = f.consumedTo || '';
  if (askPrevSort === null) askPrevSort = filters.sortBy;
  filters.sortBy = f.sort || askPrevSort;
  filters.search = f.text;
  ask.criteria = { minRating: f.minRating, maxRating: f.maxRating, releasedFrom: f.releasedFrom, releasedTo: f.releasedTo };
  setAsk(`“${question}” →`, askChipsFor(f));
}

export function clearAsk() {
  ask.criteria = null;
  filters.mediums = [...MEDIA];
  filters.dateFrom = '';
  filters.dateTo = '';
  filters.search = '';
  if (askPrevSort !== null) { filters.sortBy = askPrevSort; askPrevSort = null; }
  setAsk('', []);
}

export async function askLibrary(text) {
  if (ask.busy) return;
  // A shared view has no assistant; the text search already applies.
  if (connection.state === 'shared') return;
  ask.busy = true;
  setAsk('Thinking…', []);
  try {
    const r = await llmJson(await ensureGroqKey(), text, FIND_TASK);
    if (r.intent === 'add' && addHandler) {
      filters.search = '';
      setAsk('', []);
      addHandler(text);
      return;
    }
    if (r.intent !== 'find') {
      setAsk('I can search your library or add to it. Try "films I rated above 4 this year" or "just watched Dune, 4 stars".', []);
      return;
    }
    applyFind(normalizeFind(r), text);
  } catch (e) {
    let msg;
    if (e && e.code === 'NO_KEY') msg = 'To ask in plain language, add a Groq API key (Add new → Describe it). Showing a plain text search instead.';
    else if (e && e.code === 401) { forgetGroqKey(); msg = 'Groq rejected the API key. Update it under Add new → Describe it. Showing a plain text search instead.'; }
    else msg = `${(e && e.message) || e} Showing a plain text search instead.`;
    setAsk(msg, []);
  } finally {
    ask.busy = false;
  }
}
