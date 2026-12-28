# Visible-edit latency after reusing per-file facts

ReplayLock now adds about 1.2 s to a visible edit in Epic Stack, down from about 2.1 s. Four of four runs meet the [budget](responsiveness-budget.json), and the median of their added visible-edit times is 1,210 ms, against the 1,500 ms goal in [#139](https://github.com/adammedford/replay-lock/issues/139).

Navigation has little margin: two of the four runs were within 5 ms of its 100 ms limit. The previous build added 99 ms in one run on the same day, and 71–83 ms in the [runs of 24 December](edit-latency-2026-12-24.md).

## Results

Epic Stack at `8473afd`, on an Apple M4 Pro with Node 22.19.0, using the build of `736ac02`. Values are added medians in milliseconds over five pairs.

| Run | Cold page (2000) | Navigation (100) | Visible edit (2000) | Host busy before trials | Budget |
|---|---:|---:|---:|---:|---|
| [1](edit-latency-2026-12-26/run-1.json) | 929 | 96 | 1,222 | 10–12% | Met |
| [2](edit-latency-2026-12-26/run-2.json) | 943 | 83 | 1,194 | 10–13% | Met |
| [3](edit-latency-2026-12-26/run-3.json) | 934 | 76 | 1,198 | 10–19% | Met |
| [4](edit-latency-2026-12-26/run-4.json) | 942 | 95 | 1,254 | 10–14% | Met |
| [Previous build](edit-latency-2026-12-26/previous-build.json) | 1,283 | 99 | 2,060 | 10–13% | Fail |

Each run started once the host had been under 25% busy for 40 seconds. Old recordings (`.replaylock`) were removed before run 1 and before the previous build's run, not between runs 1–4.

The previous build is `cf45859`, run once straight afterwards. Its visible edit agrees with the [four runs of 24 December](edit-latency-2026-12-24.md) (2,004–2,205 ms).

### Earlier runs on a busy host

A first set of four, with the same build, was disturbed by unrelated work on the machine. It was repeated for that reason, and is kept here.

| Run | Cold page | Navigation | Visible edit | Host busy before trials | Budget |
|---|---:|---:|---:|---:|---|
| [1](edit-latency-2026-12-26/loaded-run-1.json) | 2,175 | 181 | 2,238 | 24–69% | Fail |
| 2 | – | – | – | – | No report: the app timed out starting without ReplayLock |
| [3](edit-latency-2026-12-26/loaded-run-3.json) | 1,321 | 107 | 1,455 | 20–28% | Fail (navigation) |
| [4](edit-latency-2026-12-26/loaded-run-4.json) | 1,371 | 83 | 1,911 | 21–44% | Met |

The budget therefore holds on a quiet host, not on a loaded one.

## Where the time goes

Three edits per build in a warm session, with timestamps added to the development server. These are diagnostic timings, not benchmark results ([before](edit-latency-2026-12-26/profile-before.txt), [after](edit-latency-2026-12-26/profile-after.txt)).

| Stage | Before | After |
|---|---:|---:|
| Change noticed, configuration reloaded | ~0.12 s | ~0.10 s |
| Analysis, server and browser in parallel | ~1.3 s | ~0.8 s |
| About 25 modules transformed again after the reload | ~0.56 s | ~0.24 s |
| Everything else until the page appears | ~0.4 s | ~0.4 s |

The second "before" edit is left out: the file watcher reported it twice, so it was analyzed twice.

### Reading the profiles

A temporary script, not kept in the repository, ran the Epic Stack development server with a recording session active and opened `/users?search=kody` in Chromium through Playwright. It then changed the page's heading three times and waited for each new heading to appear. For these runs only, `dist/dev-server.js` was edited to print a timestamp at the points below. Both builds got the same edited server file, so they differ only in the rest of `dist`. The cached Vite dependencies were deleted before each run.

The repository and its history don't record this procedure or define the fields. Both descriptions come from the script and server changes in the maintainer's local session log of 25–26 December 2026, so they can't be checked from the repository alone.

A number after `+` is milliseconds since the script began writing the changed file. Other numbers are durations or counts.

| Field | Meaning |
|---|---|
| `visible` | The new heading is rendered in the page |
| `hot` | ReplayLock starts handling the change. It appears twice if the watcher reported the change twice |
| `invalidated` | The old analysis is discarded, before the configuration is reloaded |
| `config` | The configuration is reloaded, and analysis starts |
| `analyzed` | Server and browser analysis have both finished |
| `reload` | The full-page reload is about to be sent to the browser |
| `newdoc` | The reloaded document starts running scripts |
| `transforms` | ReplayLock transform calls that started before the heading was visible |
| `slowest` | The longest of those calls |
| `last` | When the last of them finished, which can be after `visible` |
| `transform wait: union` | Time during which at least one of those calls was running. Overlaps count once |
| `first` | When the first of them started |
| `node`, `browser` | How many were for the server and for the browser |
| `plain reload … response` | Time until the server answers when the page is loaded again 2 s later with no edit |

`visible` and `newdoc` come from the browser's clock and the rest from Node's, on the same machine. Printing the timestamps adds a little time.

## The change

- Facts that depend only on one file's unchanged text are kept between edits, keyed by the parsed file.
- Lookups repeated within one analysis are done once.
- A transform no longer resolves the module's real path once per diagnostic (about 1,600 times).

The check that no input file has changed still runs on every transform. Conclusions about installed packages are not reused between edits. Reusing import resolution, which #139 allows if needed, was not needed.

## Same results as before

- `scripts/compare-dev-builds.mjs` applied 14 steps to Epic Stack with the previous and new builds, for server and browser. Analysis and transformed code were byte-identical in [all 28 comparisons](edit-latency-2026-12-26/compare.json).
- `test/acceptance/dev-analysis-cache.test.mjs` applies a sequence of edits and compares each result with a fresh process. It runs in the normal suite.
