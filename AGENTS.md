All code (especially HTML/CSS/JS) should be as simple and minimal as possible, to optimize readability and maintainability.
When you need to compare how the old version worked, search all of the files listed in `old/russian-specific-files.txt`.
Always ensure that new features are covered by tests, and that existing tests pass.

## E2E tests
Before writing, changing, or debugging any test in `tests/e2e/`, read `tests/e2e/README.md` in full — not just the parts you think you need. In particular:
- Before trying to fix a failing or flaky test, check its "Attempt log" for approaches already ruled out, and add an entry for what you try.
- Never run more than 4 workers (the suite is memory-bound; more crash). Reproduce flakes at the default settings.
- Follow its rules for helpers, settle waits, and timing-sensitive tests (no `waitForTimeout`, no widening timeouts as a fix).
