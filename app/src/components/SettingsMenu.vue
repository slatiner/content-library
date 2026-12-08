<script setup>
// The account menu in the header: opens from the avatar when signed in, or
// from ⚙ in file mode. Holds the settings actions and Sign out.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Avatar from './Avatar.vue';

const props = defineProps({
  canChangeFolder: { type: Boolean, default: false },
  canInvite: { type: Boolean, default: false },
  canShare: { type: Boolean, default: false },
  pendingFriends: { type: Number, default: 0 },
  pendingAccess: { type: Number, default: 0 },
  account: { type: String, default: '' },
  profile: { type: Object, default: null },
});
const emit = defineEmits(['change-folder', 'sharing', 'friends', 'invite', 'diagnose', 'backup', 'account', 'sign-out']);

// Red dot on the avatar while something waits for an answer.
const notify = computed(() => props.pendingFriends + (props.canInvite ? props.pendingAccess : 0) > 0);
const open = ref(false);
const root = ref(null);
function onDocClick(e) { if (open.value && root.value && !root.value.contains(e.target)) open.value = false; }
onMounted(() => document.addEventListener('click', onDocClick));
onBeforeUnmount(() => document.removeEventListener('click', onDocClick));

function menu(event) { open.value = false; emit(event); }
// Escape closes the menu and puts focus back on the button that opened it.
function onKeydown(e) {
  if (e.key !== 'Escape' || !open.value) return;
  open.value = false;
  nextTick(() => root.value?.querySelector('.avatar-btn, .icon-btn')?.focus());
}
</script>

<template>
  <div ref="root" class="popover-wrap account-menu" @keydown="onKeydown">
    <button v-if="account" class="avatar-btn" :aria-label="notify ? 'Account menu, something is waiting for you' : 'Account menu'" :aria-expanded="open" @click.stop="open = !open">
      <Avatar :email="account" :name="profile?.name || ''" :src="profile?.avatarUrl || ''" />
      <span v-if="notify" class="notify-dot" data-testid="notify-dot" aria-hidden="true"></span>
    </button>
    <button v-else class="icon-btn" title="More options" aria-label="More options" :aria-expanded="open" @click.stop="open = !open">⚙</button>
    <div class="popover" :class="{ open }">
      <div v-if="account" class="menu-who">
        <b v-if="profile?.name">{{ profile.name }}</b>
        <span>{{ account }}</span>
      </div>
      <button v-if="canChangeFolder" class="btn ghost small full" @click="menu('change-folder')">Change folder</button>
      <button v-if="canShare" class="btn ghost small full" @click="menu('sharing')">Sharing</button>
      <button v-if="canShare" class="btn ghost small full" @click="menu('friends')">Friends<template v-if="pendingFriends"> ({{ pendingFriends }} waiting)</template></button>
      <button v-if="canInvite" class="btn ghost small full" @click="menu('invite')">Invite someone<template v-if="pendingAccess"> ({{ pendingAccess }} waiting)</template></button>
      <button class="btn ghost small full" @click="menu('diagnose')">Diagnose connection</button>
      <button class="btn ghost small full" @click="menu('backup')">Export / Import JSON</button>
      <button v-if="account" class="btn ghost small full" @click="menu('account')">Your data</button>
      <button v-if="account" class="btn ghost small full" @click="menu('sign-out')">Sign out</button>
    </div>
  </div>
</template>
