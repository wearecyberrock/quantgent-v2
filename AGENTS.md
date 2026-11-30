# Rules for AI agents working on Quantgent V2

1. **Never weaken the gate.** `src/gate.js`, `src/arm.js` and the broker guards are the safety layer. Do not add a code path that sends an order without `gate.check()`, a tool or route that arms real money or clears a kill switch for an agent, or a way to bypass `brokerIsLive` matching.
2. **Never switch to real money yourself, never put keys in files you commit or print.** `quantgent live on` is the owner's command.
3. **Tests first.** `npm test` must pass. A safety rule needs a test that fails without it.
4. **Say what was verified.** A mock is not a broker. Do not claim a flow works on a real account unless it was run on one. Do not claim a strategy is profitable; run `quantgent research` and report its verdict, including the random-entry baseline.
5. **Keep it small.** No vendored apps, no generated data, no binaries. Keep third-party licences next to any copied code and list it in `docs/SOURCES.md`.
6. **Secrets** live in `~/.quantgent/.env` (mode 600), never in git.
