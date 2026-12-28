# Reading versions from `bun.lockb`

ReplayLock recognizes `bun.lockb` as a project lockfile, but does not read package versions from it.

## Why this is out of scope

Both ways of reading it are a poor fit:

- **Parsing the file.** It is Bun's internal binary format with no published specification. A parser could misread a later revision and confirm the wrong version of a trusted package.
- **Running `bun`.** Every other lockfile reader is a synchronous file parser with no dependencies. This one would start a subprocess, and its answer would depend on which `bun` is installed.

Bun replaced this format with the text `bun.lock`, which ReplayLock reads. Projects can migrate to it. Until they do, they can set `unpinned: true` on a trusted-package entry, which skips the version check.

## Prior requests

- #40: "Resolve trusted-package versions from bun.lockb (binary lockfile)"
