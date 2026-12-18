<h1 align="left">
    <img src="https://github.com/pucelle/lupos-vscode/blob/master/images/logo.png?raw=true" width="32" height="32" alt="Lupos Logo" />
    VSCode Lupos
</h1>

This VS Code extension provides syntax highlighting and IntelliSense for tagged templates in [lupos.html](https://github.com/pucelle/lupos.html) and [lupos.paint](https://github.com/pucelle/lupos.paint).



## Features

For Lupos Template Literal, this plugin provides:

- HTML & CSS Highlighting and IntelliSense
- Auto Completion
- Quick Info
- Goto Definition and References
- Diagnostics
- Quick Fix for import missing
- Renaming for Component, Property, Binding.

## Bindings and events

HTML, SVG and Paint templates support `:props` for writable properties and `:on` for dynamic event listeners. Both bindings are available without imports. Use `?:props` or `?:on` to supply a guard as the first expression.

```ts
html`<input :props=${{value: this.query}} @keydown.native=${this.handleKey} />`
paint`<Rect ?:on.up=${this.enabled, 'wheel', this.zoom} @slide:translate=${this.move} />`
```

On HTML components, `@click.native` and `@click.stop` target the host element. Use `@@click` for the component event. Paint offers filters based on the event type, including `.Ctrl+` for mouse and pointer events.

## Paint templates

Import `paint` from `lupos.paint`. The language service recognizes named imports, aliases and namespace access.

```ts
import {paint, Row, Rect, Text} from 'lupos.paint'

let view = paint`
    <Row .gap=${10}>
        <Rect .width=${100} .height=${30} .fill=${'red'} />
        <Text>Hello</Text>
    </Row>
`
```

Tag suggestions include local paint elements and auto-imports. Type `.`, `@`, `:` or `?:` to complete writable properties, declared events and bindings. The shared compiler checks template structure and TypeScript expressions, including loop variables and nested templates.



## Development and Debugging

Before running, call `npm run link` (only work in Windows) to link server part to `node_modules`.

If wanting to debug server part, please follow comments in `packages/lupos-server/src/core/logger.ts`.



## Not provided, but plan to

- Validate circular references. I believe this should be superior difficult.
- Decorates a variable or property to describe whether it gets observed.



## References

This plugin was inspired by <https://github.com/mjbvz/vscode-lit-html> and <https://github.com/runem/lit-analyzer>.
