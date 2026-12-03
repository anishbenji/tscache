/**
 * The Markdown files under `site/` that are not pages (config.ts's `srcExclude`), as globs
 * relative to `site/`: the folder's README, and the fragments pages include. The anchor check
 * (site/scripts/check-doc-anchors.ts) reads the same list, so it checks the pages the site builds.
 */
export const SRC_EXCLUDE = ["README.md", "snippets/**"];
