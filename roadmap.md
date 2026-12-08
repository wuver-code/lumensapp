## Chat improvements

- [x] Persist encrypted messages and receive them through database changes.
- [x] Store encrypted media files privately and decrypt them on display.
- [x] Sync messages newer than the local cache when opening a chat.
- [x] Verify browser encryption, storage rules, signed-in page loading, and the preview build.
- [ ] Exercise a real send/receive flow when a conversation is available; the signed-in account currently has none.

## Direct user-to-user chat

- [x] Reuse or create one-to-one conversations from people search, accepted contacts, and contact profiles.
- [x] Render the Chats list and personal profile as index routes so their detail pages open independently.
- [ ] Add locally decrypted previews and live updates to the inbox without exposing server ciphertext.
- [ ] Show clear loading and unavailable states in a conversation.
- [ ] Verify profile-to-chat navigation and encrypted persistence with available signed-in test data.
