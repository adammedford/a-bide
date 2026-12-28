# Wider analysis in the annotated (V1) workflow

ReplayLock does not widen what the V1 static analyzer accepts as safe. V1 is the annotated workflow: `scan` without `--dev`, and cases recorded through Vitest. It gets maintenance and bug fixes only.

## Why this is out of scope

Development capture (V2) is the product, so new analysis precision goes there.

For example, V1 reports this function as needing review with `UNKNOWN_CALL`, because it does not recognize `new RangeError(...)`:

```ts
export function requirePositive(value: number): number {
  if (value <= 0) throw new RangeError("value must be positive");
  return value;
}
```

`scan --dev` reports the same function as eligible in both realms. V2 keeps its own catalog of built-ins, separate from V1's.

Widening V1 also has a cost. Its catalog version is part of every `@replaylock assume-pure` fingerprint, so adding a constructor makes existing assumptions stale.

The V1 result is cautious, not wrong. A V1 user can still add `@replaylock assume-pure`.

A V1 result that wrongly calls an unsafe function safe is a bug, and is in scope.

## Prior requests

- #37: "Unresolved global constructor calls (new Error, new RangeError, etc.) always classify as unknown evidence"
