# Capturing code whose imports have unsupported effects

A callable stays ineligible when importing its module runs initialization effects that ReplayLock does not support, such as writing globals, registering listeners, or logging.

## Why this is out of scope

Replay must import the module, so those effects would run during `verify`. Supporting them needs proof that each effect cannot run, or a loader that stops it before it does. Neither is available:

- Two experiments in proving initializer branches safe (#125, #126) unlocked none of the eleven Epic Stack callables named in #106.
- The evaluation of refusing whole import graphs before they run (#127) is incomplete. It prevents effects, and does not promise to make any callable eligible.

Skipping the effects, trusting named packages, or falling back to real I/O would break the guarantee that replay performs no unsupported effects.

Declared external calls (#107, #108, #109) were delivered without this.

## What would reopen it

A named, valuable callable that is blocked only by import effects and cannot be unblocked by declaring an external call.

The evaluation is kept on `prototype/reference-preparation-127` and `prototype/constrained-import-admission`. Do not delete those branches. The options and safety rules are in `docs/plans/effectful-module-imports.md`.

## Prior requests

- #106: "Fix analyzer false positives and let verify import modules that read the environment" (the part not delivered by #124)
- #123: "Decision: safe handling of effectful module imports before completing #106"
- #127: "Evaluate pre-evaluation whole-graph import refusal (#123)"
