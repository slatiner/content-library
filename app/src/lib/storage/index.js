// The storage adapter (#41). All reads and writes of the library go through one
// of these, so the backend can change (file -> Supabase -> PocketBase) without
// touching the views.
//
// An adapter is created with setStatus(state, text, account, profile), which it
// calls to report the connection: state is 'checking' | 'none' | 'signedOut' |
// 'needsInvite' | 'ok' | 'warn' | 'unsupported'; account is the signed-in email,
// if any; profile is { name, avatarUrl, isAdmin, defaultVisibility } from the
// sign-in provider and the account's membership, or null.
// kind is 'file' or 'supabase'.
// It provides:
//   init()                  restore a previous connection; entries[] or null
//   connect()               user action to connect (pick a folder / sign in); entries[] or null
//   reconnect()             user action to restore access or retry; entries[] or null
//   signOut()               (supabase only)
//   redeemInvite(code)      (supabase only) join with an invite code; entries[] or null
//   joinWithCode(code)      (supabase only) redeem without loading the library
//   createInvite()          (supabase only, admins) { code, expiresAt }
//   listInvites()           (supabase only, admins) recent invites
//   requestAccess(message)  (supabase only, signed in, not a member) ask for a code
//   listAccessRequests()    (supabase only, admins) [{ userId, email, name, message, createdAt }]
//   dismissAccessRequest(u) (supabase only, admins)
//   viewer()                (supabase only) who is viewing a share link:
//                           { state: 'signedOut' | 'needsInvite' | 'member', email, requestedAt }
//   ownStatusOf(medium, t)  (supabase only) 'consumed' | 'wishlist' | '' for the viewer's own copy
//   setDefaultVisibility(l) (supabase only) the library's default level (#20)
//   shareLink(entryId)      (supabase only) secret link token; null entryId = library
//   listShareLinks()        (supabase only) [{ token, entryId, createdAt }]
//   revokeShareLink(token)  (supabase only)
//   sharedByLink(token)     (supabase only, works signed out) { ownerName, entries } or null
//   friendLink() / resetFriendLink()  (supabase only) the member's friend link token
//   friendLinkOwner(token)  (supabase only) { name, state: 'self'|'friends'|'pending'|'new' } or null
//   requestFriend(token)    (supabase only) 'requested' | 'friends'; throws the database's message
//   friendRequests()        (supabase only) [{ userId, name, avatarUrl, createdAt }] waiting for you
//   respondFriendRequest(userId, accept)  (supabase only)
//   friends()               (supabase only) [{ userId, name, avatarUrl, since }]
//   removeFriend(userId)    (supabase only)
//   friendEntries(userId)   (supabase only) a friend's entries as shared with you, no notes
//   exportAccount()         (supabase only) everything stored for the account, one object (#29)
//   deleteAccount()         (supabase only) delete the account and its data, then sign out
//   saveEntry(entry, all)   create or update one entry (all = the full list after the change)
//   deleteEntry(id, all)    delete one entry (all = the full list after the change)
//   replaceAll(all)         replace the whole library (Export/Import "Replace all")
//   readSecrets()           secrets.json from the data folder, or null
//   llmEndpoint()           (supabase only) { url, headers } of the assistant's
//                           Groq proxy for the signed-in user, or null
//
// The file version passes `all` straight to disk. A row-based backend (#15)
// uses entry/id and ignores `all`.
export { createFileStorage } from './fileStorage.js';
export { createSupabaseStorage } from './supabaseStorage.js';
