import {afterEach, describe, expect, it} from 'vitest'
import {activate, deactivate} from '../../src/index'
import {autoCompletion} from '../../src/auto-completion'
import {
	MockTextDocument,
	MockTextEditor,
	Position,
	Range,
	Selection,
	fireTextDocumentChange,
	resetVSCodeMock,
	window,
} from './vscode-mock'

const flushAsyncEdits = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(resetVSCodeMock)

describe('client activation', () => {
	it('registers and disposes the document listener', async () => {
		let subscriptions: {dispose(): void}[] = []
		activate({subscriptions} as never)

		let document = new MockTextDocument('const view = html`$')
		window.activeTextEditor = new MockTextEditor(document)
		fireTextDocumentChange({document, contentChanges: [{range: new Range(new Position(0, 18), new Position(0, 18)), rangeLength: 0, rangeOffset: document.text.length - 1, text: '$'}]})
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`${}')
		expect(subscriptions).toHaveLength(1)
		subscriptions[0].dispose()
		expect(deactivate()).toBeUndefined()
	})
})

describe('autoCompletion', () => {
	it.each([
		['paint`\n\t<${this.container}>', '<Rect />', '\t\t'],
		['paint`\n\t<${this.container}>\n\t\t<Rect />', '</>', '\t'],
		['paint`\n\t<Row>', '<${this.container}>', '\t\t'],
	])('indents dynamic paint tags after %s', async (prefix, suffix, indent) => {
		let document = new MockTextDocument(prefix + '\n' + suffix)
		window.activeTextEditor = new MockTextEditor(document)
		autoCompletion({document, contentChanges: [{rangeOffset: prefix.length, text: '\n'}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe(prefix + '\n' + indent + suffix)
	})

	it('inserts braces and places the cursor between them', async () => {
		let document = new MockTextDocument('const view = html`<div>$')
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: document.text.length - 1, text: '$'}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`<div>${}')
		expect(document.offsetAt(editor.selection.active)).toBe(document.text.length - 1)
	})

	it('does nothing outside TypeScript template literals', async () => {
		let document = new MockTextDocument('const value = "$"', 'javascript')
		window.activeTextEditor = new MockTextEditor(document)
		autoCompletion({document, contentChanges: [{rangeOffset: document.text.length - 2, text: '$'}]} as never)
		await flushAsyncEdits()
		expect(document.text).toBe('const value = "$"')
	})

	it('eats the redundant quote when a closing backtick pair is inserted', async () => {
		let sourceBeforeInsert = 'const view = html`<div></div>'
		let document = new MockTextDocument(sourceBeforeInsert + '``')
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({
			document,
			contentChanges: [{rangeOffset: sourceBeforeInsert.length, text: '``'}],
		} as never)
		await flushAsyncEdits()

		expect(document.text).toBe(sourceBeforeInsert + '`')
		expect(document.offsetAt(editor.selection.active)).toBe(document.text.length)
	})

	it('adds one indentation level after an unfinished tag', async () => {
		let before = 'const view = html`\n\t<Componentvalue`'
		let start = before.indexOf('value')
		let text = before.slice(0, start) + '\n\t' + before.slice(start)
		let document = new MockTextDocument(text)
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: '\n\t'}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`\n\t<Component\n\t\tvalue`')
	})

	it.each([
		{label: 'LF', lineBreak: '\n', insertedIndent: '\t'},
		{label: 'CRLF', lineBreak: '\r\n', insertedIndent: '\t'},
		{label: 'already indented CRLF', lineBreak: '\r\n', insertedIndent: '\t\t'},
	])('indents an opening component tag after Enter with $label', async ({lineBreak, insertedIndent}) => {
		let before = '\tconst view = html`<Article .name=${params.name} />`'
		let start = before.indexOf('<Article')
		let insertedText = lineBreak + insertedIndent
		let document = new MockTextDocument(before.slice(0, start) + insertedText + before.slice(start))
		let editor = new MockTextEditor(document)
		let cursorPosition = document.positionAt(start + insertedText.length)
		editor.selection = new Selection(cursorPosition, cursorPosition)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: insertedText}]} as never)
		await flushAsyncEdits()

		let expected = '\tconst view = html`' + lineBreak + '\t\t<Article .name=${params.name} />`'

		expect(document.text).toBe(expected)
		expect(editor.selection.active).toEqual(new Position(1, 2))
	})

	it('indents a template interpolation inside an opening tag', async () => {
		let before = 'const view = html`<div>${value}`'
		let start = before.indexOf('${')
		let insertedText = '\n'
		let document = new MockTextDocument(before.slice(0, start) + insertedText + before.slice(start))
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: insertedText}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`<div>\n\t${value}`')
		expect(editor.selection.active).toEqual(new Position(1, 1))
	})

	it.each([
		{prefix: '\t123', lineBreak: '\n', expectedIndent: '\t'},
		{prefix: '\t123', lineBreak: '\r\n', expectedIndent: '\t'},
		{prefix: '\t<div>', lineBreak: '\n', expectedIndent: '\t\t'},
		{prefix: '\t</div>', lineBreak: '\n', expectedIndent: '\t'},
	])('indents a moved span according to the preceding content $prefix', async ({prefix, lineBreak, expectedIndent}) => {
		let before = 'const view = html`<div>' + lineBreak + prefix + '<span>`'
		let start = before.indexOf('<span>')
		let insertedText = lineBreak + '\t'
		let document = new MockTextDocument(before.slice(0, start) + insertedText + before.slice(start))
		let editor = new MockTextEditor(document)
		let cursorPosition = document.positionAt(start + insertedText.length)
		editor.selection = new Selection(cursorPosition, cursorPosition)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: insertedText}]} as never)
		await flushAsyncEdits()

		let expected = before.slice(0, start) + lineBreak + expectedIndent + before.slice(start)

		expect(document.text).toBe(expected)
		expect(editor.selection.active).toEqual(new Position(2, expectedIndent.length))
	})

	it.each([
		{label: 'LF', lineBreak: '\n', insertedIndent: '\t'},
		{label: 'CRLF', lineBreak: '\r\n', insertedIndent: '\t'},
		{label: 'already indented CRLF', lineBreak: '\r\n', insertedIndent: '\t\t'},
	])('indents span content after Enter with $label', async ({lineBreak, insertedIndent}) => {
		let before = 'const view = html`' + lineBreak + '\t<span>${123}</span>`'
		let start = before.indexOf('${')
		let insertedText = lineBreak + insertedIndent
		let document = new MockTextDocument(before.slice(0, start) + insertedText + before.slice(start))
		let editor = new MockTextEditor(document)
		let cursorPosition = document.positionAt(start + insertedText.length)
		editor.selection = new Selection(cursorPosition, cursorPosition)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: insertedText}]} as never)
		await flushAsyncEdits()

		let expected = 'const view = html`' + lineBreak + '\t<span>' + lineBreak + '\t\t${123}</span>`'

		expect(document.text).toBe(expected)
		expect(editor.selection.active).toEqual(new Position(2, 2))
	})

	it.each([
		{lineBreak: '\n', indent: '\t\t', inserted: '\t\t\t'},
		{lineBreak: '\r\n', indent: '    ', inserted: '  '},
	])('aligns a closing tag after interpolations with its opener using $indent', async ({lineBreak, indent, inserted}) => {
		let prefix = [
			'\treturn html`',
			indent + '<div>',
			indent + "\t${t('warlock_pets_bind_level', granted.minimum_skill_level)}: ${name}",
		].join(lineBreak)
		let suffix = '</div>`'
		let insertedText = lineBreak + inserted
		let document = new MockTextDocument(prefix + insertedText + suffix)
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: prefix.length, text: insertedText}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe(prefix + lineBreak + indent + suffix)
		expect(editor.selection.active).toEqual(new Position(3, indent.length))
	})

	it.each([
		{lineBreak: '\n', indent: '\t\t', inserted: '\t\t\t'},
		{lineBreak: '\r\n', indent: '    ', inserted: '  '},
	])('aligns the final tooltip brace with the interpolation line using $indent', async ({lineBreak, indent, inserted}) => {
		let prefix = [
			'return html`<div',
			indent + ':tooltip=${description,',
			indent + "\t{position: 'l', touchFallback: true, className: 'monster-modifier-tooltip'}",
		].join(lineBreak)
		let insertedText = lineBreak + inserted
		let suffix = '}></div>`'
		let document = new MockTextDocument(prefix + insertedText + suffix)
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: prefix.length, text: insertedText}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe(prefix + lineBreak + indent + suffix)
		expect(editor.selection.active).toEqual(new Position(3, indent.length))
	})

	it('leaves an inner object closing brace at its own indentation', async () => {
		let prefix = 'return html`<div\n\t:tooltip=${description,\n\t\t{position: "l"'
		let insertedText = '\n\t\t'
		let text = prefix + insertedText + '}}></div>`'
		let document = new MockTextDocument(text)
		window.activeTextEditor = new MockTextEditor(document)

		autoCompletion({document, contentChanges: [{rangeOffset: prefix.length, text: insertedText}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe(text)
	})

	it('aligns a self-closing delimiter with a multi-line opening tag', async () => {
		let before = 'const view = html`\n\t<BaseItem\n\t\t.id=${baseItem.id}\n\t\t.size=${49} />`'
		let start = before.indexOf('/>')
		let insertedText = '\n\t\t\t'
		let document = new MockTextDocument(before.slice(0, start) + insertedText + before.slice(start))
		let editor = new MockTextEditor(document)
		window.activeTextEditor = editor

		autoCompletion({document, contentChanges: [{rangeOffset: start, text: insertedText}]} as never)
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`\n\t<BaseItem\n\t\t.id=${baseItem.id}\n\t\t.size=${49} \n\t/>`')
		expect(editor.selection.active).toEqual(new Position(4, 1))
	})

	it('restores tabs eaten when completing a closing HTML tag', async () => {
		let document = new MockTextDocument('const view = html`\n\t\t<a>\n</a>\n`')
		let editor = new MockTextEditor(document)
		editor.selection = new Selection(new Position(2, 4), new Position(2, 4))
		window.activeTextEditor = editor

		autoCompletion({
			document,
			contentChanges: [
				{range: new Range(new Position(2, 4), new Position(2, 4)), rangeLength: 0, rangeOffset: 31, text: '>'},
				{range: new Range(new Position(2, 0), new Position(2, 2)), rangeLength: 2, rangeOffset: 27, text: ''},
			],
		} as never)
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`\n\t\t<a>\n\t\t</a>\n`')
		expect(editor.selection.active).toEqual(new Position(2, 6))
	})

	it('restores closing-tag indentation when VS Code reports only the typed character', async () => {
		let document = new MockTextDocument('const view = html`\n\t\t<a>\n</a>\n`')
		let editor = new MockTextEditor(document)
		editor.selection = new Selection(new Position(2, 4), new Position(2, 4))
		window.activeTextEditor = editor

		autoCompletion({
			document,
			contentChanges: [{
				range: new Range(new Position(2, 3), new Position(2, 3)),
				rangeLength: 0,
				rangeOffset: 30,
				text: '>',
			}],
		})
		await flushAsyncEdits()

		expect(document.text).toBe('const view = html`\n\t\t<a>\n\t\t</a>\n`')
		expect(editor.selection.active).toEqual(new Position(2, 6))
	})
})
