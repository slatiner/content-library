<script setup>
// Friends (#34, #35): your friend link, requests waiting for you, your friends
// (view their library read-only, remove), and the answer to a friend link you
// opened. Nothing is shared with anyone until you accept their request.
import { ref, watch } from 'vue';
import {
  friendLink, resetFriendLink, friendLinkUrl, friendLinkOwner, requestFriend,
  listFriends, removeFriend, listFriendRequests, respondFriendRequest, refreshFriendRequests,
} from '../state.js';
import Modal from './Modal.vue';

const open = defineModel('open', { type: Boolean, default: false });
// A friend link opened from outside (?friend=TOKEN), waiting for an answer.
const props = defineProps({ linkToken: { type: String, default: '' } });
const emit = defineEmits(['handled', 'view']);

const requests = ref([]);
const friends = ref([]);
const incoming = ref(null); // { name, state } for props.linkToken
const status = ref('');
const busy = ref(false);

const who = (name) => name || 'Someone';

async function refresh() {
  try {
    [requests.value, friends.value] = await Promise.all([listFriendRequests(), listFriends()]);
    refreshFriendRequests();
  } catch (e) { status.value = e.message; }
}

async function lookUpLink() {
  incoming.value = null;
  if (!props.linkToken) return;
  try {
    incoming.value = await friendLinkOwner(props.linkToken);
    if (!incoming.value) { status.value = 'That friend link doesn\'t work any more. Ask for a new one.'; emit('handled'); }
  } catch (e) { status.value = e.message; }
}

watch(open, (isOpen) => {
  if (!isOpen) return;
  status.value = '';
  refresh();
  lookUpLink();
});

async function send() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await requestFriend(props.linkToken);
    status.value = result === 'friends'
      ? `You and ${who(incoming.value?.name)} are friends.`
      : `Request sent. ${who(incoming.value?.name)} has to accept it before anything is shared.`;
    incoming.value = null;
    emit('handled');
    await refresh();
  } catch (e) { status.value = e.message; }
  finally { busy.value = false; }
}

function notNow() { incoming.value = null; emit('handled'); }

async function answer(r, accept) {
  try {
    await respondFriendRequest(r.userId, accept);
    status.value = accept ? `${who(r.name)} is now your friend.` : 'Request declined.';
    await refresh();
  } catch (e) { status.value = e.message; await refresh(); }
}

async function remove(f) {
  if (!confirm(`Remove ${who(f.name)} from your friends? They stop seeing your friends-only entries.`)) return;
  try { await removeFriend(f.userId); status.value = `${who(f.name)} removed.`; await refresh(); }
  catch (e) { status.value = e.message; }
}

function view(f) {
  open.value = false;
  emit('view', f);
}

async function copyLink(token) {
  const url = friendLinkUrl(token);
  try { await navigator.clipboard.writeText(url); status.value = 'Friend link copied. Anyone who opens it can ask to be your friend; you approve each one.'; }
  catch { status.value = `Copy this link: ${url}`; }
}

async function copyMine() {
  try { await copyLink(await friendLink()); } catch (e) { status.value = e.message; }
}

async function reset() {
  if (!confirm('Make a new friend link? The old one stops working. Friends you already have stay.')) return;
  try { await copyLink(await resetFriendLink()); status.value = `New link copied. The old one no longer works.`; }
  catch (e) { status.value = e.message; }
}
</script>

<template>
  <Modal v-model:open="open">
    <h2>Friends</h2>

    <div v-if="incoming && incoming.state === 'new'" class="field friend-incoming">
      <p class="form-sub" style="margin:0 0 8px;"><b>{{ who(incoming.name) }}</b> sent you their friend link. Send them a friend request? Once they accept, you can see each other's friends-only entries (never notes).</p>
      <button class="btn small" :disabled="busy" @click="send">Send request</button>
      <button class="btn ghost small" @click="notNow">Not now</button>
    </div>
    <div v-else-if="incoming" class="field friend-incoming">
      <p class="form-sub" style="margin:0 0 8px;">
        <template v-if="incoming.state === 'self'">That's your own friend link. Send it to someone else.</template>
        <template v-else-if="incoming.state === 'friends'">You and {{ who(incoming.name) }} are already friends.</template>
        <template v-else>You already asked {{ who(incoming.name) }}. They have to accept.</template>
      </p>
      <button class="btn ghost small" @click="notNow">OK</button>
    </div>

    <div v-if="requests.length" class="field">
      <label>Requests</label>
      <ul class="share-list">
        <li v-for="r in requests" :key="r.userId">
          <span>{{ who(r.name) }} wants to be friends</span>
          <span>
            <button class="btn small" @click="answer(r, true)">Accept</button>
            <button class="btn ghost small" @click="answer(r, false)">Decline</button>
          </span>
        </li>
      </ul>
    </div>

    <div class="field">
      <label>Your friends</label>
      <ul v-if="friends.length" class="share-list">
        <li v-for="f in friends" :key="f.userId">
          <span>{{ who(f.name) }}</span>
          <span>
            <button class="btn small" @click="view(f)">View library</button>
            <button class="btn ghost small" @click="remove(f)">Remove</button>
          </span>
        </li>
      </ul>
      <p v-else class="form-sub" style="margin:0;">No friends yet. Send someone your friend link.</p>
    </div>

    <div class="field" style="margin-top:16px;border-top:1px solid var(--line);padding-top:16px;">
      <label>Your friend link</label>
      <p class="form-sub" style="margin:0 0 8px;">Send it to someone who has an account. They ask, you approve. A friend sees the entries you've set to Friends or Public, never your notes.</p>
      <button class="btn small" @click="copyMine">Copy friend link</button>
      <button class="btn ghost small" @click="reset">New link</button>
    </div>

    <div class="status" role="status">{{ status }}</div>
    <div class="form-actions">
      <button class="btn ghost" @click="open = false">Close</button>
    </div>
  </Modal>
</template>
