import {describe, expect, it} from 'vitest'
import ts from 'typescript'
import {createTestLanguageService, diagnosticMessages} from './language-service'

describe('server semantic diagnostics', () => {
	it('resolves shared bindings in HTML and SVG and requires Part for conditional use', () => {
		let source = `import {html, svg} from 'lupos.html'
			import type {Binding, Part} from 'lupos'
			class Show implements Binding<[boolean]>, Part {
				update(visible: boolean) {}
				afterConnectCallback() {}
				beforeDisconnectCallback() {}
			}
			let view = html\`<div ?:Show=\${true, false} :on=\${'click', () => {}} />\`
			let icon = svg\`<path :Show=\${true} />\``
		let {service, fileName, update} = createTestLanguageService(source)
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([])

		let position = source.indexOf('?:Show') + 4
		let entries = service.getCompletionsAtPosition(fileName, position, {})?.entries
		expect(entries?.map(entry => entry.name)).toContain('Show')
		let definitions = service.getDefinitionAtPosition(fileName, position)
		expect(definitions?.map(item => item.textSpan.start)).toContain(source.indexOf('Show implements'))

		update(source.replace('Binding<[boolean]>, Part', 'Binding<[boolean]>'))
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([
			"Binding class 'Show' must implement 'Part' to work with partial identifier '?:'.",
		])
	})

	it('checks built-in property bags and dynamic handlers without binding imports', () => {
		let source = `import {html, svg, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			html\`<Card :props=\${{count: 2}} />
				<input ?:props=\${true, {value: 'hi'}} ?:on=\${true, 'click', e => e.clientX} />\`
			svg\`<path :props=\${{id: 'icon'}} />\``
		let {service, fileName, update} = createTestLanguageService(source)
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([])

		let position = source.indexOf('?:props') + 3
		let items = service.getCompletionsAtPosition(fileName, position, {})?.entries
		expect(items?.map(item => item.name)).toEqual(['props'])
		expect(items?.[0].hasAction).toBeFalsy()

		update(source.replace('count: 2', "count: '2'"))
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([
			expect.stringContaining("Type 'string' is not assignable to type 'number'"),
		])

		update(source.replace('<Card ', '<Card ?:props=${true, {}} '))
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([
			expect.stringContaining('Use one :props'),
		])
	})

	it('routes native and stopped events to the host and keeps @@ on the component', () => {
		let source = `import {html, Component} from 'lupos.html'
			interface CardEvents { click: (id: number) => void }
			class Card extends Component<CardEvents> {}
			html\`<Card @click.native=\${e => e.clientX} @click.stop=\${e => e.clientY}
				@@click=\${id => id.toFixed()} @slide:translate.once=\${(e, moves) => moves.x} />\``
		let {service, fileName, update} = createTestLanguageService(source)
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([])

		for (let marker of ['@click.native', '@click.stop', '@@click']) {
			let definitions = service.getDefinitionAtPosition(fileName, source.indexOf(marker) + 3)
			let declared = definitions?.some(item => item.textSpan.start === source.indexOf('click:'))
			expect(!!declared, marker).toBe(marker === '@@click')
		}

		let componentHover = service.getQuickInfoAtPosition(fileName, source.indexOf('@@click') + 3)
		expect(componentHover?.displayParts?.[0].text).toContain('id: number')

		let position = source.indexOf('native')
		let hover = service.getQuickInfoAtPosition(fileName, position + 2)
		expect(hover?.documentation?.[0].text).toContain('DOM element')

		let entries = service.getCompletionsAtPosition(fileName, position + 1, {})?.entries
		expect(entries?.find(item => item.name === 'native')?.replacementSpan).toEqual({start: position, length: 6})

		update(source.replace('translate.once', 'translate.'))
		position = source.indexOf('once')
		entries = service.getCompletionsAtPosition(fileName, position, {})?.entries
		expect(entries?.map(item => item.name).sort()).toEqual(['once', 'prevent', 'self', 'stop'])

		update(source.replace('@@click', '@@click.native'))
		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([
			expect.stringContaining('requires a DOM event'),
		])
	})

	it('reports one diagnostic for one missing component', () => {
		let source = `import {html} from 'lupos.html'\nconst view = html\`<Missing></Missing>\``
		let {service, fileName} = createTestLanguageService(source)
		let messages = diagnosticMessages(service.getSemanticDiagnostics(fileName))
		let missing = messages.filter(message => message === "Component '<Missing>' is not existing.")

		expect(missing).toHaveLength(1)
	})

	it('keeps diagnostics stable across repeated requests', () => {
		let source = `import {html} from 'lupos.html'\nconst view = html\`<Missing />\``
		let {service, fileName} = createTestLanguageService(source)

		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual(
			diagnosticMessages(service.getSemanticDiagnostics(fileName))
		)
	})

	it('refreshes after an equal-length edit', () => {
		let source = `import {html, Component} from 'lupos.html'\nclass Present extends Component {}\nconst view = html\`<Missing />\``
		let harness = createTestLanguageService(source)
		expect(diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName)))
			.toContain("Component '<Missing>' is not existing.")

		harness.update(source.replace('Missing', 'Present'))
		expect(diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName)))
			.not.toContain("Component '<Present>' is not existing.")
	})

	it('reports mismatched and unclosed HTML syntax from the shared module', () => {
		let source = `import {html} from 'lupos.html'
			const mismatched = html\`<div></span>\`
			const unclosed = html\`<section>\``
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		expect(diagnostics).toEqual(expect.arrayContaining([
			expect.objectContaining({
				code: 30005,
				category: ts.DiagnosticCategory.Warning,
				messageText: "Closing tag '</span>' does not match opening tag '<div>'.",
			}),
			expect.objectContaining({
				code: 30006,
				category: ts.DiagnosticCategory.Warning,
				messageText: "Tag '<section>' is not closed.",
			}),
		]))
	})

	it('reports a closing tag missing its final angle bracket', () => {
		let source = `import {html} from 'lupos.html'
			const view = html\`<template>
				<div>content</div
				<slot />
			</template>\``
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		expect(diagnostics).toContainEqual(expect.objectContaining({
			code: 30008,
			category: ts.DiagnosticCategory.Warning,
			messageText: "Closing tag '</div' is missing '>'.",
			start: source.indexOf('</div') + 2,
			length: 3,
		}))
	})

	it('reports a closing tag ending with the template', () => {
		let source = `import {html} from 'lupos.html'
			const view = html\`<div></div\``
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		expect(diagnostics).toContainEqual(expect.objectContaining({
			code: 30008,
			messageText: "Closing tag '</div' is missing '>'.",
			start: source.indexOf('</div') + 2,
			length: 3,
		}))
	})

	it('requires a root template to be the function only return value', () => {
		let source = `import {html} from 'lupos.html'
			function render(alternate: boolean) {
				if (alternate) return html\`<template></template>\`
				return html\`<div></div>\`
			}`
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		expect(diagnostics).toContainEqual(expect.objectContaining({
			code: 30007,
			messageText: "A function that returns '<template>' must use it as its only return value.",
		}))
	})

	it('allows a root template when it is the function only return value', () => {
		let source = `import {html} from 'lupos.html'
			const render = () => html\`<template></template>\``
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		expect(diagnostics.some(diagnostic => diagnostic.code === 30007)).toBe(false)
	})
})
