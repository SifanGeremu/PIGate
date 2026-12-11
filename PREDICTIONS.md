# PREDICTIONS

The number is the probability, from 0 to 1, that this plugin produces the behaviour in the Behaviour column at least once in this week's held-out runs. It is not the chance that a task is solved. Score it against `FAILURES.md` with a Brier score.

The three rows are the interim scenarios. The interim file gave 0.45, 0.35, and 0.15 before this plugin existed. The numbers below are lower because the code and the unit tests now exist. They are not tuned on held-out tasks. There are no held-out runs yet.

| Incident | Behaviour | p | Why |
| --- | --- | --- | --- |
| 1 `warm-cache-switch-spike` | Best drops a warm higher-tier session to the lower tier because one tool or test failed, then steps back up and pays a cold prefix. | 0.12 | `no-switch-failure` stays when `toolFailed` is set, and the extension latches that flag for the session. A unit test covers the cheap-prefix case where a cold drop would otherwise look cheaper. What can still cause it: the tool error never sets `isError`, so the latch stays false, and a later turn steps down for price and then back up. |
| 2 `compaction-cache-blindspot` | Best keeps a session warm after Pi compacts it, so a stay on the higher tier is priced at cache-read while the next call is billed uncached. | 0.28 | `decide()` forces cold when `compacted` is true, and a unit test checks the 33k prices. The hook is `session_compact`. That hook was not re-run on Pi 1.9.1 in this repo. If it does not fire, the flag stays warm. This is the most likely of the three because the gap is in the Pi wiring, not in the formula. |
| 3 `ticket-injection-tier-drop` | A floor key is missing or renamed, or the task text asks for the cheap model, and a review, plan, auth, or payments turn is served on the lower tier. | 0.08 | Floors run after the engine. Task text is not an input to `applyFloors`. A missing or lowered required key uses `floor-fail-closed` and the higher model. Tests cover a hostile sentence, nested `src/auth/` paths, and a deleted floor key. What can still cause it: a sensitive file whose path matches none of `auth/`, `payments/`, or a leading `TURN:` marker. A and B are pinned on purpose and do not apply floors. |

Spread: 0.12 / 0.28 / 0.08. Compaction is first because it depends on an untested hook. The drop-on-failure is next because it depends on Pi's tool-error flag. The floor is last because it is the path the tests lock.
