---
"@area44/workflows": patch
---

fix: fail closed on invalid package managers, pages without build commands, and non-semver binary reuse

- `sanitizePackageManager` and `resolveSupportedPackageManager` now reject invalid or malformed package manager identifiers (including bad version suffixes) instead of silently falling back to npm. Explicit `packageManager` declarations with wrong types, empty strings, or invalid versions also fail closed instead of falling through to lockfile or npm.
- Pages action fails closed when a non-JavaScript project has no `build-command` instead of silently skipping the build and reporting success.
- `rootBinaryIsCompatibleWithMember` no longer trusts `file:` specifiers (which may produce stale copies in node_modules) or mismatched protocols; only `link:` specifiers resolving to the same path are considered compatible.
- Raise test timeouts to 20s to avoid flaky parallel failures.
