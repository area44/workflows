---
"@area44/workflows": patch
---

fix(autofix): compare workspace root and member tool ranges with semver

- Replace the major-only version comparison with semver range intersection so
  partial overlaps (e.g. `>=8.0.0 <10.0.0` vs `^9.0.0`) and 0.x ranges
  (`^0.3.0` vs `^0.4.0`) are decided correctly.
- Reject the folded workspace root binary when the member declares a non-overlapping
  range and require a project install instead of silently running the root version.
- Update the `provisioningCwd` contract comment to document member-first resolution
  and the compatible-root fallback.
