# Project Instructions

## General

- Always refer to [the project spec](./SPEC.md) for anything regarding the app's design choice.
- Try to minimize decision making. But dont assume, always ask the user for more context. Again, everything should be in the project spec.

## Files Editing

- Always run `bun check` (no need to use `tsc`, bun has its own typechecker), `bun run lint`, `bun run format` and `bun run test` (not `bun test`!) after making a change on source files and make sure there are no linting errors nor testing fails.
    - If only working on project specs, skip this
- **Dont** ever use comments, unless its already in the file
- If new decisions are made and were not on the spec, add it where appropriate
- **Dont** push changes automatically, commits are fine as long as its still local
