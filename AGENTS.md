# Project architecture rules

- Keep encrypted chat history in `public.messages`, device-only plaintext in IndexedDB, and encrypted attachment bytes in private Storage; use Realtime broadcasts only for ephemeral signals so the service never stores chat plaintext.