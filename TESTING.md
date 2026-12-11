
# MENYA v1.1 Rectification Test Report

**Test date:** 11 December 2026

## Passed

- `npm run check`: passed; syntax-checked all 18 JavaScript files in the extracted project, including the new migration and check script.
- AES-256-GCM primitive harness: passed round-trip encryption/decryption, BufferJSON-compatible Buffer and Uint8Array restoration, tenant-specific authenticated-data isolation, and tamper rejection. The harness stubbed Baileys and the database adapter; it did not execute a real database-backed auth store.
- Baileys 6.7.18 auth-state contract review: checked the exact v6.7.18 tagged `use-multi-file-auth-state.ts`, package export barrel, and utility export barrel. The implementation mirrors the version's `AuthenticationState`, `keys.get`, `keys.set`, `initAuthCreds`, `BufferJSON`, and app-state-sync-key hydration behavior.
- Render Free and Neon Free deployment limitations: reviewed current official provider documentation.

## Version compatibility note

The earlier Baileys authentication-state contract review was performed against version 6.7.18.

The current `package.json` specifies Baileys 6.7.22. The earlier review does not establish that the implementation is compatible with 6.7.22. Recheck the authentication-state contract against the installed version before treating WhatsApp authentication as verified.

## Blocked / Not Run

- `npm install`: did not complete within the execution environment's 180-second and 30-second attempts. Dependencies were therefore not available for runtime integration tests.
- `npm run check` was run under Node v22.16.0 in this environment; the project target remains Node 20.x.
- Knex migrations (including the worker lease migration) were not executed against a real SQLite or PostgreSQL/Neon database. The database-backed single-worker lease was not exercised.
- Real database-backed encrypted auth reads/writes, deletion, restoration, and tenant isolation were not exercised.
- Combined server startup, health endpoint, dashboard HTTP response, registration, login, administrator login, and graceful process shutdown were not integration-tested.
- Worker polling, restart restoration, concurrent customer sessions, QR connection, pairing-code connection, disconnect, and reconnect were not tested against WhatsApp.
- Group commands and moderation permissions were syntax-reviewed but not exercised in a live WhatsApp group.
- Daraja sandbox STK Push, callback delivery, STK Query, failure handling, receipt/phone/amount matching, and subscription extension were not run because no Daraja credentials or callback environment were supplied.
- Render and Neon deployment were not performed.
- The automated test suite introduced during rectification must also be executed with `npm test`. Its results should be recorded here after the tests have actually run.

## Release Status

**Prepared for controlled installation and integration testing. Not production-certified.**

Complete the blocked tests before accepting customers or live payments.

Preserve a secure backup of `SESSION_ENCRYPTION_KEY`; changing or losing it makes stored WhatsApp sessions unreadable.
