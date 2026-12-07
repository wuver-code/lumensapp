# Complete direct user-to-user chat

## Scope
Finish the one-to-one chat journey using the existing accepted-contact model. Keep the existing security rules: encrypted message history stays in `public.messages`, readable plaintext stays on each device in IndexedDB, and attachments stay encrypted in private Storage. No group chats or plaintext message storage.

## What will change
1. **One direct-chat path:** Reuse or create the same one-to-one conversation from people search, the accepted-contact list, and a contact profile; open that conversation directly instead of sending profile users back to generic search.
2. **Useful inbox:** Show the other contact and latest locally decrypted message (or a clear encrypted attachment/first-message label), retain conversation search, and refresh the list when conversation or message activity changes.
3. **Reliable chat screen:** Add clear loading and unavailable states for conversations, preserve encrypted send/receive, local cache sync, private encrypted media, and ephemeral typing/delivery signals.
4. **Verification:** Check inbox, profile-to-chat navigation, chat loading, persistent encrypted writes, and existing storage rules where the available signed-in test data permits.

## Technical approach
- Use the existing Lovable Cloud conversations, membership, messages, and private media bucket; add no schema unless the current contracts prove insufficient.
- Reuse the current browser Supabase client and local IndexedDB store. Never display server ciphertext as message text.
- Preserve the existing requirement that users accept each other before sending messages.
