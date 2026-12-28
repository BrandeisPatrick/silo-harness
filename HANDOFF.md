# Handoff: Silo Harness 0.23.0

As of 2026-12-28. For whoever, person or agent, takes the project on from here. Update or delete this file when 0.23.0 is out.

## Where things stand

- **The code is merged.** 0.23.0 is in `main` ([pull request 37](https://github.com/BrandeisPatrick/silo-harness/pull/37)).
- **The release is a draft, on hold.** `v0.23.0` has its notes, the DMG, the zip and the `silo` command package. It is built from commit `fc82e1c5`, which the tag will point at. Only people with write access see it, under [Releases](https://github.com/BrandeisPatrick/silo-harness/releases). The latest public release is 0.22.0.
- **The website already shows the 0.23.0 pages**, since it is served from `docs/` on `main`, while its downloads are still 0.22.0.
- **`next` is behind `main`.** It has nothing `main` lacks, so it can be fast-forwarded. [docs/releasing.md](docs/releasing.md) expects development to happen there.
- **No other branch holds unmerged work.** The one commit on `settings-json` is already in `main` under another hash.

## What waits for the owner

1. **Try "Continue with ChatGPT" with a real account.** It is one of the three highlights and has only been tested against a stand-in for OpenAI. See the steps below.
2. **Say yes to publishing.** Do not publish the draft, push to or merge into `main`, or make paid model calls without the owner's explicit yes.

## First next step

The ChatGPT test, with the app from the draft's DMG. It needs the owner at a Mac, because only they can sign in.

1. Install the app. It is not notarized: open it once, then System Settings → Privacy & Security → Open Anyway.
2. Settings → Models → **Continue with ChatGPT**, and allow Silo to use the plan in the browser.
3. Check that a model is chosen, send a short message and get an answer. Quit, reopen and send another. Then sign out.

How it should behave is in [Subscription plans](docs/configure.md#subscription-plans); the code is `src/main/providers/chatgpt.ts`, the test `test/chatgpt.js`.

- **It works:** take "ChatGPT plan untried" out of Known issues, in `CHANGELOG.md` and in the draft's notes, and ask the owner about publishing.
- **It does not:** fix it, then rebuild and recheck by [docs/releasing.md](docs/releasing.md), steps 2 to 5. The draft's files, checksums, notes and target commit all have to be replaced. Or ask the owner whether to ship with it as a known issue.

Without the owner, start on the needless permission questions below.

## Failing tests

Run on an Apple silicon Mac on 2026-12-27.

**Headless suite (`npm test`): 270 of 276 pass**, one of them, `session-folders`, only when run again (its temporary folder could not be removed the first time).

| Test | What happens | Kind |
| --- | --- | --- |
| `guard-lines` | `cd sub; echo a > ../f` and `cd sub/deep && touch ../../f` ask as writes outside the project, though they stay in it | Bug in the app, on the safe side: it asks when it need not |
| `links-out` | `echo x > scratch/a`, through a link that stays allowed, asks as well | The same |
| `managed-midrun` | Its check of what a run itself allowed, where only the organisation allows, fails | Probably the same cause; not confirmed |
| `prune-batches` | The cached prefix changes at three batches in 48 requests, the third near the end; the test allows two | Not looked into further |
| `flows-each` | The phone's alert arrives 23 to 43 ms after the test looks | Timing in the test |
| `ssh-connection` | A Mac's long `TMPDIR` makes the control socket fall back to `/tmp`, as `src/main/machines/ssh.ts` intends | The test's expectation; passes with a short `TMPDIR` |

The first three pass when the checkout is under `/private/tmp` and fail under `/Users`. The place to look is `src/main/permissions/` (`command-guard.ts`, `outward-places.ts`).

**Live checks from source (`npm run test:live`)**

- `agents-at-work`: one check fails, a sidebar row is drawn anew while its time counts up.
- `run-error` and `first-run`: fail on a Mac that has Ollama installed (for `run-error` that cause is a guess).
- `panels` and `turn-done`: pass when `TMPDIR` has no symbolic link in its path. `sidebar` passes when its window is visible.
- `compaction`, with a real model and a very small context window: old tool results were not trimmed automatically, twice. `/compact` by hand worked.

**The files in the draft:** all 20 packaged checks that need no real model pass on the app from the zip; `smoke` and `packaged` pass on the app in the DMG. `sandbox-real`, with a real model, passed on an earlier build of the same app code.

## Other known gaps

- The build is ad-hoc signed and not notarized.
- `npm audit --omit=dev` finds nothing. The full audit lists 8 (1 high, 7 moderate), all in packaging tools; most need another version of electron-builder.
- The README's screenshots are from 2026-12-26, and the window's code has changed since. The commands to redo them are in [docs/releasing.md](docs/releasing.md).

## Picking it up

```
git clone https://github.com/BrandeisPatrick/silo-harness.git
cd silo-harness && npm ci
npm run typecheck && npm test
npm start
```

[docs/architecture.md](docs/architecture.md) explains the code, [docs/releasing.md](docs/releasing.md) the release.
