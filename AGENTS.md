# Project architecture rules

- Keep encrypted chat history in `public.messages`, device-only plaintext in IndexedDB, and encrypted attachment bytes in private Storage; use Realtime broadcasts only for ephemeral signals so the service never stores chat plaintext.
- Centralize one-to-one conversation reuse and creation in a shared browser helper so every chat entry point applies the same contact and membership checks.
- Keep full-page lists in index route files and make any parent route render `<Outlet />`, so sibling detail pages mount on direct navigation.