import type TS from 'typescript'
import {ts} from '../core'
import {HTMLNode, TemplateSlotPlaceholder} from '../lupos-ts-module'
import type {Template} from './template'


/** Close only an unfinished paint element. Dynamic constructors use the anonymous closing tag. */
export function getPaintClosingTag(template: Template, offset: number): TS.JsxClosingTagInfo | undefined {
	let result: TS.JsxClosingTagInfo | undefined
	let afterSlash = template.content.slice(offset - 2, offset) === '</'

	template.root.visit(node => {
		if (!node.tagName || node.tagStart < 0 || node.tagEnd < 0) {
			return
		}

		let opening = node.tagEnd === offset && node.closureEnd < 0
		let closing = afterSlash && node.closureEnd === offset && template.content[offset] !== '>'
		if (opening || closing) {
			let name = TemplateSlotPlaceholder.isDynamicComponent(node.tagName) ? '' : node.tagName
			result = {newText: (closing ? '' : '</') + name + '>'}
		}
	})

	return result
}


/** Map both ends independently because expressions between them change the offset. */
export function getPaintTagPair(template: Template, offset: number): TS.LinkedEditingInfo | undefined {
	let result: TS.LinkedEditingInfo | undefined

	template.root.visit(node => {
		let name = node.tagName
		if (!name || node.closureEnd <= node.tagEnd) {
			return
		}

		let close = node.closureEnd - name.length
		if (template.content.slice(close - 2, node.closureEnd) !== '</' + name) {
			return
		}

		if (node.nameStart <= offset && offset <= node.nameEnd || close <= offset && offset <= node.closureEnd) {
			result = {
				ranges: [node.nameStart, close].map(start => ({
					start: template.localOffsetToGlobal(start),
					length: name.length,
				})),
				wordPattern: '[\\w:$-]+',
			}
		}
	})

	return result
}


/** Fold only complete multiline pairs, keeping the opening and closing tags visible. */
export function getPaintFolds(template: Template): TS.OutliningSpan[] {
	let spans: TS.OutliningSpan[] = []

	template.root.visit(node => {
		let close = getClosingStart(template, node)
		if (close < 0 || !template.content.slice(node.tagEnd, close).includes('\n')) {
			return
		}

		let start = template.localOffsetToGlobal(node.tagEnd)
		let opening = template.localOffsetToGlobal(node.tagStart)
		spans.push({
			textSpan: {start, length: template.localOffsetToGlobal(close) - start},
			hintSpan: {start: opening, length: start - opening},
			kind: ts.OutliningSpanKind.Code,
			bannerText: '...',
			autoCollapse: false,
		})
	})

	return spans
}


/** Reindent standalone markup without changing text nodes or TypeScript expressions. */
export function formatPaint(template: Template, start: number, end: number, options: TS.EditorSettings) {
	let changes: TS.TextChange[] = []
	let text = template.sourceFile.text
	let lineStart = text.lastIndexOf('\n', template.globalStart - 1) + 1
	let base = text.slice(lineStart, template.globalStart).match(/^[ \t]*/)![0]
	let indent = options.convertTabsToSpaces ? ' '.repeat(options.indentSize ?? options.tabSize ?? 4) : '\t'
	let depth = 1

	template.root.visit(node => {
		if (node.tagStart < 0) {
			return
		}

		let expected = base + indent.repeat(depth)
		align(node.tagStart, expected)
		for (let attr of node.attrs ?? []) {
			align(attr.nameStart, expected + indent)
		}

		if (node.tagEnd > 0) {
			let delimiter = template.content[node.tagEnd - 2] === '/' ? '/>' : '>'
			align(node.tagEnd - delimiter.length, expected)
		}

		let close = getClosingStart(template, node)
		if (close >= 0) {
			align(close, expected)
		}

		depth++
		return () => {
			depth--
		}
	})

	return changes

	/** Change only whitespace entirely inside the requested source range. */
	function align(local: number, expected: string) {
		let offset = template.localOffsetToGlobal(local)
		let line = text.lastIndexOf('\n', offset - 1) + 1
		let prefix = text.slice(line, offset)
		if (line >= start && offset <= end && prefix !== expected && /^[ \t]*$/.test(prefix)) {
			changes.push({span: {start: line, length: prefix.length}, newText: expected})
		}
	}
}


/** The parser stores the end of the closing name, including anonymous closures. */
function getClosingStart(template: Template, node: HTMLNode) {
	if (node.closureEnd <= node.tagEnd || node.tagStart < 0) {
		return -1
	}

	return template.content.lastIndexOf('</', node.closureEnd - 1)
}
