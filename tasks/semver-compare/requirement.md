Write a function `compareSemver(a, b)` that compares two Semantic Versioning
2.0.0 version strings by precedence. Return exactly `-1` if `a` has lower
precedence than `b`, `1` if `a` has higher precedence, and `0` if they have
equal precedence.

A valid version string is `MAJOR.MINOR.PATCH`, optionally followed by `-` and a
pre-release, optionally followed by `+` and build metadata, in that order:

- MAJOR, MINOR and PATCH are non-negative integers written in decimal digits
  with no leading zeros (`0` is allowed, `01` is not).
- The pre-release is one or more identifiers separated by dots. Each identifier
  is non-empty and uses only ASCII letters, digits and hyphens (`[0-9A-Za-z-]`).
  An identifier made only of digits is numeric and must not have leading zeros.
- The build metadata is one or more identifiers separated by dots. Each
  identifier is non-empty and uses only `[0-9A-Za-z-]`. Leading zeros are
  allowed in build metadata.
- Nothing else is allowed: no surrounding whitespace, no `v` prefix, no missing
  components.

If either argument is not a valid version string, throw an Error.

Precedence rules:

1. Compare MAJOR, then MINOR, then PATCH, numerically. The first difference
   decides.
2. If those are equal, a version with a pre-release has lower precedence than
   the same version without one.
3. If both have a pre-release, compare their identifiers one by one from left
   to right. The first difference decides:
   - two numeric identifiers compare numerically;
   - two non-numeric identifiers compare lexically by ASCII code (so uppercase
     letters sort before lowercase letters, and a string sorts before any
     longer string it is a prefix of);
   - a numeric identifier always has lower precedence than a non-numeric one.
   If every shared identifier is equal, the pre-release with more identifiers
   has higher precedence.
4. Build metadata is ignored for precedence: two versions that differ only in
   build metadata are equal.
