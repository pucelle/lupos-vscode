import {describe, expect, it} from 'vitest'
import {createTestLanguageService, diagnosticMessages} from './language-service'


/** Small paint API with the generic event and element hierarchy used by the compiler. */
const PAINT_TYPES = `
declare module 'lupos.paint' {
	import {Binding, CompiledTemplateResult, Part, PropsBindingBase} from 'lupos'

	export function paint(strings: TemplateStringsArray, ...values: unknown[]): PaintCompiledTemplateResult
	export class PaintTemplateMaker { private template: true }
	export type PaintCompiledTemplateResult = CompiledTemplateResult<PaintTemplateMaker>
	export type PaintPrimitiveRenderResult = PaintCompiledTemplateResult | PaintElement
		| string | number | boolean | null | undefined | readonly PaintRenderResult[]
	export type PaintRenderResult = PaintPrimitiveRenderResult | Promise<PaintPrimitiveRenderResult>
	export interface PaintBinding<T> extends Binding<[T, ...any[]]>, Partial<Part> {
		update(value: T, ...rest: any[]): void
	}
	export class EventFirer<E> {
		on<K extends keyof E>(name: K, handler: E[K], scope?: unknown): void
	}
	interface Gestures {
		'slide:translate': (event: TouchEvent, moves: {x: number, y: number}) => void
	}
	type PaintGestures = {
		[K in keyof Gestures]: Gestures[K] extends (event: TouchEvent, ...args: infer A) => void
			? (event: TouchEvent, ...args: A) => void : never
	}
	type PaintEvents<E> = E & PaintGestures & {
		click: (event: MouseEvent) => void
		wheel: (event: WheelEvent) => void
	}
	export class PaintPropsBinding<T> extends PropsBindingBase<T> {
		constructor(element: T, context: unknown)
	}
	export class PaintRefBinding {
		constructor(element: PaintElement, context: unknown)
	}
	export class PaintOnBinding<T extends PaintElement> {
		constructor(element: T, context: unknown, modifiers?: string[])
		update<K extends keyof PaintEvents<{}>>(name: K, handler: PaintEvents<{}>[K], options?: object, modifiers?: string[]): void
	}
	export class PaintTransitionBinding<T extends PaintElement> {
		constructor(element: T, context: unknown, modifiers?: string[])
		update(transition: unknown): void
	}
	export abstract class PaintElement<E = any> extends EventFirer<PaintEvents<E>> {
		private element: true
		width: number
		readonly bounds: number
		protected internal: number
	}
	export class PaintGroup<E = {}> extends PaintElement<E> {}
	export class PaintComponent<E = {}> extends PaintGroup<E> {}
	export class Row extends PaintGroup { gap: number }
	export class Rect extends PaintElement<{}> { fill: string }
	export class TextBlock extends PaintElement<{}> { text: string }
	export class Text extends TextBlock {}
}
`


/** Load a paint consumer alongside the existing HTML fixture. */
function setup(source: string, files: Record<string, string> = {}) {
	let harness = createTestLanguageService(source, {'C:/project/paint.d.ts': PAINT_TYPES, ...files})
	let {service, fileName} = harness

	/** Request completion at the end of a distinct piece of source text. */
	function complete(before: string) {
		let offset = harness.read().indexOf(before)
		expect(offset).toBeGreaterThanOrEqual(0)
		return service.getCompletionsAtPosition(fileName, offset + before.length, {})?.entries ?? []
	}

	/** Read mapped semantic messages from the current revision. */
	function messages() {
		return diagnosticMessages(service.getSemanticDiagnostics(fileName))
	}

	return {...harness, complete, messages}
}


describe('paint language service', () => {
	it('resolves aliases, local classes, controls and package auto-imports without DOM tags', () => {
		let source = `
			import {paint as draw, Rect as Box, PaintComponent} from 'lupos.paint'
			class Local extends PaintComponent {}
			class RequiresArg extends Local { constructor(n: number) { super() } }
			class Other {}
			let view = draw\`<\`
		`
		let {service, fileName, complete, update} = setup(source, {
			'C:/project/tile.ts': "import {PaintComponent} from 'lupos.paint'\nexport class Tile extends PaintComponent {}",
		})
		let items = complete('draw`<')
		let names = items.map(item => item.name)
		expect(names).toEqual(expect.arrayContaining(['Box', 'Local', 'Text', 'Row', 'slot', 'lu:if', 'lu:for']))
		for (let name of ['Other', 'RequiresArg', 'PaintElement', 'lu:portal', 'span', 'svg']) {
			expect(names).not.toContain(name)
		}

		expect(items.find(entry => entry.name === 'lu:if')?.isSnippet).toBe(true)
		let pos = source.lastIndexOf('<') + 1
		expect(items.find(item => item.name === 'Row')?.hasAction).toBe(true)
		let details = service.getCompletionEntryDetails(fileName, pos, 'Row', {}, undefined, {}, undefined)
		expect(details?.codeActions?.[0].changes[0].textChanges[0].newText).toContain('Row')

		update(source.replace('draw`<', 'draw`<Ti'))
		expect(complete('<Ti').find(entry => entry.name === 'Tile')?.labelDetails?.description).toBe('./tile')
		update(source.replace('draw`<', 'draw`<lu:'))
		expect(complete('<lu:').map(entry => entry.name)).toContain('lu:await')
	})

	it('completes built-in bindings, conditional props and transition groups without imports', () => {
		let source = `import {paint, Rect} from 'lupos.paint'
			paint\`<Rect ?:props=\${true, {width: 10}} :ref.binding=\${value => value?.update({})}
				:transition.global.enter=\${null} />\``
		let {messages, complete, update} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('?:p').map(item => item.name)).toEqual(['props'])
		expect(complete('?:p')[0].hasAction).toBeFalsy()
		expect(complete(':ref.b').map(item => item.name)).toEqual(['binding'])

		update(source.replace('global.enter', 'global.'))
		expect(complete('global.').map(item => item.name)).toEqual(['enter', 'leave'])

		update(source.replace(':ref.binding', ':'))
		expect(complete('}} :').map(item => item.name).sort()).toEqual(['on', 'ref', 'transition'])

		update(source.replace('width: 10', "width: 'bad'"))
		expect(messages()).toEqual([expect.stringContaining("Type 'string' is not assignable to type 'number'")])

		update(source.replace('?:props', ':props').replace('true, ', '').replace(':ref.binding', '?:props'))
		expect(messages().join()).toContain('Use one :props')
	})

	it('uses the shared modifier rules for mapped gestures, mouse, wheel and custom listeners', () => {
		let source = `import {paint, PaintComponent} from 'lupos.paint'
			class Card extends PaintComponent<{pick: () => void}> {}
			paint\`<Card @slide:translate.once=\${(e, moves) => moves.x} @click.Ctrl+Shift+.left=\${e => e.clientX}
				?:on.up=\${true, 'wheel', e => e.deltaY} @pick.once=\${() => {}} />\``
		let {messages, complete, update, service, fileName} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('@sl').map(item => item.name)).toContain('slide:translate')
		let hover = service.getQuickInfoAtPosition(fileName, source.indexOf('@slide') + 2)
		expect(hover?.displayParts?.[0].text).toContain('moves')
		let definition = service.getDefinitionAtPosition(fileName, source.indexOf('@slide') + 2)?.[0]
		expect(definition?.textSpan.start).toBe(PAINT_TYPES.indexOf("'slide:translate'"))

		update(source.replace('.left', '.').replace('on.up', 'on.up.').replace('pick.once', 'pick.'))
		let mouse = complete('Ctrl+Shift+.').map(item => item.name)
		expect(mouse).toContain('left')
		expect(mouse).not.toContain('Alt+')
		expect(complete('on.up.').map(item => item.name).sort()).toEqual(['once', 'prevent', 'self', 'stop'])
		expect(complete('pick.').map(item => item.name)).toEqual(['once'])

		update(source.replace('on.up', 'on.up.down'))
		expect(messages()).toEqual([expect.stringContaining("conflicting paint event modifier 'down'")])
	})

	it('uses instantiated event maps and infers dynamic constructors inside loops', () => {
		let source = `
			import {paint, Rect, PaintComponent} from 'lupos.paint'
			class Card extends PaintComponent<{pick: (id: number) => void}> {}
			paint\`<Card @pick=\${id => id.toFixed()} />
				<lu:for \${Ctor} of \${[Rect]}><\${Ctor} .width=\${2} /></lu:for>\`
		`
		let {messages, complete, update, service, fileName} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('@p').map(item => item.name)).toEqual(['pick'])
		expect(complete('.wi').map(item => item.name)).toEqual(['width'])
		let position = source.indexOf('@pick') + 2
		expect(service.getDefinitionAtPosition(fileName, position)?.[0].textSpan.start).toBe(source.indexOf('pick:'))
		let hover = service.getQuickInfoAtPosition(fileName, position)
		expect(hover?.displayParts?.map(part => part.text).join('')).toContain('id: number')

		update(source.replace(' /></lu:for>', '>child</></lu:for>'))
		expect(messages().join()).toContain('cannot contain children')
	})

	it('offers writable inherited inputs, events and bindings and navigates to their declarations', () => {
		let source = `
			import {paint, PaintComponent} from 'lupos.paint'
			interface Events { select: (id: number) => void }
			class Card extends PaintComponent<Events> { title = '' }
			class resize { update(value: number, height: number) {} }
			let view = paint\`<Card .title=\${'a'} .width=\${10} @select=\${id => id.toFixed()} ?:resize=\${true, 1, 2}></Card>\`
		`
		let {service, fileName, complete, messages, update} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('@sel').map(item => item.name)).toEqual(['select'])
		expect(complete('?:res').map(item => item.name)).toEqual(['resize'])
		let refs = service.getReferencesAtPosition(fileName, source.indexOf('.title') + 1)
		expect(refs?.map(ref => ref.textSpan.start)).toContain(source.indexOf('title ='))

		for (let [usage, definition] of [['<Card', 'Card extends'], ['.title', 'title ='], ['@select', 'select:'], [':resize', 'resize {']]) {
			let pos = source.indexOf(usage) + 2
			let definitions = service.getDefinitionAtPosition(fileName, pos)
			expect(definitions?.map(def => def.textSpan.start), usage).toContain(source.indexOf(definition))
		}

		for (let name of ['Card', 'title', 'resize']) {
			let pos = source.lastIndexOf(name)
			expect(service.findReferences(fileName, pos)?.flatMap(group => group.references).length).toBeGreaterThan(1)
			let locations = service.findRenameLocations(fileName, source.indexOf(name), false, false, {})
			expect(locations?.map(location => location.textSpan.start), name).toContain(pos)
		}

		update(source.replace('.width', '.'))
		expect(complete("'} .").map(item => item.name)).toEqual(['width'])
	})

	it('reports each invalid input once, plus constructor, binding and structural errors', () => {
		let source = `
			import {paint, Rect, type PaintBinding} from 'lupos.paint'
			class NeedsArg extends Rect { constructor(value: number) { super() } }
			class resize implements PaintBinding<number> { update(n: number) {} }
			let view = paint\`<NeedsArg /><Rect .missing=\${1} .width=\${'bad'} :resize=\${false} @unknown=\${() => {}} />
				<lu:else></lu:else><Rect>child</Rect>\`
		`
		let {messages} = setup(source)
		let errors = messages()
		expect(errors.filter(error => error.includes('missing'))).toHaveLength(1)
		for (let fragment of ['Expected 1 arguments', 'string', 'boolean', 'unknown', 'must follow', 'cannot contain children']) {
			expect(errors.some(error => error.includes(fragment)), errors.join('\n')).toBe(true)
		}
	})

	it('maps typed loop locals, nested literals, dynamic tags and slots alongside HTML', () => {
		let source = `
			import * as p from 'lupos.paint'
			import {Row, Rect, Text} from 'lupos.paint'
			import {html, svg} from 'lupos.html'
			let rows = [{id: 42}]
			let view = p.paint\`
				<\${Row} .gap=\${2}>
					<lu:for \${item, index} of \${rows} key="id">
						<Rect .width=\${item.id + index} />
					</lu:for>
					<lu:for \${rows} key=\${row => row.id}>\${row => p.paint\`<Text>\${row.id}</Text>\`}</lu:for>
					<slot name="title">fallback</slot><slot />
				</>
			\`
			let web = html\`<div></div>\`
			let icon = svg\`<svg><path .id=\${'icon'} /></svg>\`
		`
		let {service, fileName, complete, messages} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('item.').map(item => item.name)).toContain('id')
		expect(complete('<div').map(item => item.name)).toContain('div')
		let svgProperty = source.indexOf('.id=', source.indexOf('let icon')) + 1
		let hover = service.getQuickInfoAtPosition(fileName, svgProperty)
		expect(hover?.displayParts?.map(part => part.text).join('')).toContain('id: string')
		expect(complete('.ga').map(item => item.name)).toContain('gap')
		let pos = source.indexOf('item.id')
		expect(service.getDefinitionAtPosition(fileName, pos)?.[0].textSpan.start).toBe(source.indexOf('item,'))
		expect(service.findRenameLocations(fileName, pos, false, false, {})?.map(item => item.textSpan.start))
			.toContain(source.indexOf('item,'))
	})

	it('checks projected slots, caching and branching with the shared paint rules', () => {
		let source = `
			import {paint, PaintComponent, Rect} from 'lupos.paint'
			class Panel extends PaintComponent {
				render() { return paint\`<slot name="title">fallback</slot>\` }
			}
			let value: number = 1
			paint\`
				<Panel><Rect slot="title" /></Panel>
				<lu:if \${true} cache>one</lu:if><lu:elseif \${false}>two</lu:elseif><lu:else>three</lu:else>
				<lu:keyed \${value} cache><Rect /></lu:keyed>
				<lu:switch \${value} cache>
					<lu:case \${1}>first</lu:case>
					<lu:default>other</lu:default>
				</lu:switch>
				<lu:cache>\${paint\`<Rect />\`}</lu:cache>
				<lu:await \${Promise.resolve('done')}>waiting</lu:await>
			\`
		`
		let {messages, update, complete} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('Rect sl').map(entry => entry.name)).toContain('slot')
		expect(complete('true} ca').map(entry => entry.name)).toContain('cache')

		update(source.replace('slot="title"', 'slot=""').replace('lu:await', 'lu:portal'))
		expect(messages().join()).toContain('nonempty static name')
		expect(messages().join()).toContain('Unsupported paint control')
	})

	it('checks paint content, cache and await against the current render types', () => {
		let source = `import {paint, Rect} from 'lupos.paint'
			let view = paint\`
				\${[true, new Rect(), Promise.resolve('text')]}
				<lu:cache>\${42}</lu:cache>
				<lu:await \${Promise.resolve(() => 1)}>waiting</lu:await>
				\${() => 2}
			\``
		let {messages} = setup(source)
		let errors = messages()
		expect(errors).toHaveLength(3)
		for (let type of ['CompiledTemplateResult', 'PaintPrimitiveRenderResult', 'PaintRenderResult']) {
			expect(errors.some(error => error.includes(type)), errors.join('\n')).toBe(true)
		}
	})

	it('refreshes a consumer after a property change in another file', () => {
		let source = "import {paint} from 'lupos.paint'\nimport {Card} from './card'\npaint`<Card .value=${1} />`"
		let card = "import {PaintComponent} from 'lupos.paint'\nexport class Card extends PaintComponent { value = 0 }"
		let path = 'C:/project/card.ts'
		let {messages, complete, update} = setup(source, {[path]: card})
		expect(messages()).toEqual([])
		expect(complete('.val').map(item => item.name)).toContain('value')
		update(card.replace('value', 'other'), path)
		expect(messages().join()).toContain('value')
		expect(complete('.val').map(item => item.name)).not.toContain('value')
	})

	it('links and folds paired tags across expressions and formats only standalone markup', () => {
		let source = "import {paint, Row, Rect} from 'lupos.paint'\npaint`\n<Row .gap=${1}>\n<Rect />\n</Row>\n`"
		let {service, fileName, update} = setup(source)
		let open = source.indexOf('<Row')
		let close = source.indexOf('</Row>')
		let linked = service.getLinkedEditingRangeAtPosition(fileName, close + 3)
		expect(linked?.ranges.map(span => span.start)).toEqual([open + 1, close + 2])
		let highlights = service.getDocumentHighlights(fileName, open + 2, [fileName])
		expect(highlights?.[0].highlightSpans.map(item => item.textSpan)).toEqual(linked?.ranges)
		let folds = service.getOutliningSpans(fileName)
		expect(folds.some(span => span.textSpan.start === source.indexOf('>') + 1
			&& span.textSpan.start + span.textSpan.length === close)).toBe(true)

		let options = {convertTabsToSpaces: true, indentSize: 2}
		let changes = service.getFormattingEditsForDocument(fileName, options)
		let indents = changes.filter(change => change.span.start >= open)
		expect(indents.map(change => change.newText)).toEqual(['  ', '    ', '  '])
		let selection = service.getFormattingEditsForRange(fileName, open, close - 1, options)
		expect(selection.map(change => change.newText)).toEqual(['  ', '    '])

		for (let [opening, closing] of [['<Row>', '</Row>'], ['<${Row}>', '</>'], ['<Row></', 'Row>']]) {
			let text = source.slice(0, open) + opening + '`'
			update(text)
			expect(service.getJsxClosingTagAtPosition(fileName, text.length - 1)?.newText).toBe(closing)
		}
	})

	it('ignores unrelated functions named paint', () => {
		let source = "import {paint as draw} from 'lupos.paint'\nfunction paint(t: TemplateStringsArray) {}\npaint`<div bad />`"
		let {messages, complete} = setup(source)
		expect(messages()).toEqual([])
		expect(complete('<div')).toEqual([])
	})
})
