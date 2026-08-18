// The strings this repository bans, assembled from fragments.
//
// CI (and the hygiene suite) grep the whole tree for these literals, so the
// files that ENFORCE the bans must not contain them verbatim — otherwise the
// checks fail on their own enforcement code. Concatenation is the cheapest way
// to hold the value without writing the literal.

/** Permission-bypass / auto-approval flags no CLI child may ever receive. */
export const BANNED_CLI_FLAGS = Object.freeze([
  `--dangerously${'-skip-permissions'}`,
  `--permission${'-mode'}`,
  `--add${'-dir'}`,
  `--full${'-auto'}`,
  `danger${'-full-access'}`,
]);

/** The retired grading-axis names (SPEC.md renamed all four). */
export const RETIRED_AXIS_NAMES = Object.freeze([
  `sl${'op'}`,
  `useful${'ness'}`,
  `dens${'ity'}`,
  `brain ${'rot'}`,
  `brain-${'rot'}`,
]);

/** HTML sinks that must never appear under extension/src. */
export const BANNED_HTML_SINKS = Object.freeze([
  `inner${'HTML'}`,
  `insertAdjacent${'HTML'}`,
]);

/** Matches an absolute personal home path (the CI "no /Users" scan). */
export const PERSONAL_PATH_RE = new RegExp(`/Users${'[/]'}[A-Za-z0-9._~-]`);
