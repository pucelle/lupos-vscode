# Changes


# 1.4.1

- Fixed a memory leak that kept old TypeScript programs alive across edits and template completions.
- Fixed a memory leak when TypeScript clears its semantic cache or disposes the language service. The plugin now releases cached mirror data and rebuilds it on demand after cleanup.


# 1.4.0

- Added support for `paint` templates from `lupos.paint`, including syntax highlighting, typed completions, auto-imports, diagnostics, hover, navigation, references and rename.
- Added tag closing, linked editing, indentation, formatting and folding for paint templates.


# 1.3.12

- Pressing Enter before a closing tag now aligns it with the matching opening tag.
- Pressing Enter before the closing `}` of a template interpolation now matches the indentation of the line containing `${`.


# 1.3.11

- Refresh template property resolution when an imported component changes, so new properties resolve on the component without editing the template.


# 1.3.10

- Completing <lu:> now reuses the existing `>`, preventing the duplicated `>>`.
- Fix the template interpolation `${...}` highlight in `<svg>`.


# 1.3.9

- Adjust auto indent when previous line not starts with tag.
- Fix sometimes completion inside `${...}` los issue.


# 1.3.8

- Support control tags snippets.


# 1.3.7

- Support `key` property for `<lu:for>`.


# 1.3.6

- Report an error when a template component is imported using `import type`.
- Exclude properties already assigned on the same component tag from analyzing property name completions.


# 1.3.5

- For ``html`|<Article />` ``, when enter, `<` will have an additional tab before.

# 1.3.4

- `<div>|${...}`, after enter, `$` will have an additional tab before.


# 1.3.3

- Input enter at `<...|/>`, will align `/>` with start `<`.


# 1.3.2

- Support deconstructed syntax for `lu:for` like `<lu:for ${[a, b]} of ...>` or `<lu:for ${{a, b}} of ...>`.


# 1.3.1

- Ignore `${}` within html comments.
- Ignore mirroring lib ts files.


# 1.3.0

- html`...`, when input the last '`', vscode will auto complete it to '``', and we will delete one.
- Support html syntax and the only `<template>` returned diagnostics.
- Fix closing a tag in html template cause indentation loss.
- Support component, property, binding renaming.
- New typescript mirror to support full typescript language syntaxes within template.


# 1.2.0

- Supports `<lu:cache>`.


# 1.1.4

- Supports `enter` and `leave` modifier for `:transition`.


# 1.1.3

- Better tabs completion when editing HTML template.


# 1.1.2

- Prefers importing components or bindings from relative path.


# 1.1.1

- Removes support for `:slot`.


# 1.1.0

- When input `<div` and enter, will add an additional tab indent for attributes.


# 1.0.23

- Fix a issue which cause `<div ${...}>; complete as attribute name.


# 1.0.22

- Fix conflicts with Vue Official.
