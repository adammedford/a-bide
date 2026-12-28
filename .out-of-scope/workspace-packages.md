# Running from a workspace package

ReplayLock works on one project directory with its own lockfile. It does not support a package inside a workspace (monorepo) whose lockfile is in a parent directory.

## Why this is out of scope

The request was to read a workspace package's dependency versions from `pnpm-lock.yaml`. That alone would not let anyone record from a workspace package:

- Recording needs a lockfile in the current directory, and stops without one.
- Imports of sibling packages are outside the project directory, so calls into them are skipped as `UNKNOWN_MODULE`.

Real support means deciding what a project is when its lockfile and some of its source are outside its directory. That is a design of its own, and no application piloted so far has needed it.

Supporting only runs from the workspace root would be a poor substitute. Packages can use different versions of the same dependency, so one trusted-package entry would have no single version to check.

## What would reopen it

A named pilot application that is a workspace package. Start with a spec that covers finding the lockfile, sibling packages, and version lookup together.

## Prior requests

- #39: "Resolve trusted-package versions for pnpm workspace projects"
