import type TS from 'typescript'
import {ProjectContext} from '../core'
import {TemplateBasis, TemplatePartParser, TemplatePart, TemplatePartType, ScopeTree, TemplateSlotPlaceholder, HTMLRoot} from '../lupos-ts-module'
import {TemplateEmbeddedRegions} from './embedded-regions'
import {Position} from 'vscode-languageserver-types'
import {OriginTranslator} from './types'


/** If source file doesn't changed, Template will keep same for same template. */
export class Template extends TemplateBasis implements OriginTranslator {

	readonly context: ProjectContext

	/** Paint markup only needs the shared tree and position mapper. */
	private regions?: TemplateEmbeddedRegions

	/** Parse native language regions on first use. */
	get embedded(): TemplateEmbeddedRegions {
		return this.regions ??= new TemplateEmbeddedRegions(this)
	}

	/** Parsed template slots. */
	readonly parts: TemplatePart[] = []

	constructor(tagName: TemplateBasis['tagName'], node: TS.TemplateLiteral, scopeTree: ScopeTree, context: ProjectContext) {
		let {string, mapper} = TemplateSlotPlaceholder.toTemplateContent(node)
		let valueNodes = TemplateSlotPlaceholder.extractTemplateValues(node)

		// A tag still being typed at EOF needs a delimiter for the shared scanner.
		let incompleteTag = tagName === 'paint' && /<[A-Za-z][\w:$-]*$/.test(string)
		let root = HTMLRoot.fromString(incompleteTag ? string + ' ' : string)

		super(tagName, node, string, root, valueNodes, mapper, scopeTree, context.helper)

		this.context = context

		this.initParts()
	}

	private initParts() {
		let partsParser = new TemplatePartParser(this.root, this.valueNodes, false, this.onPart.bind(this), this.context.helper)
		partsParser.parse()

		// Print parts:
		// if (this.content.includes('LG')) {
		// 	Logger.log(this.content)

		// 	for (let part of this.parts) {
		// 		let p = {...part} as any
		// 		p.node = null

		// 		Logger.log(p)
		// 	}
		// }
	}

	/** Add part to part list. */
	private onPart(part: TemplatePart) {
		this.parts.push(part)
	}

	/** Get slot at specified position. */
	getPartAt(temOffset: number): TemplatePart | undefined {
		let part = this.findPartAt(temOffset)
		if (!part) {
			return undefined
		}

		// For completion of `<|`.
		if (part.type === TemplatePartType.SlottedText || part.type === TemplatePartType.UnSlottedText) {
			let offset = temOffset - part.start
			let text = part.node.text!

			// `<|`
			if (text[offset - 1] === '<'
				&& (offset === text.length || !/\w/.test(text[offset]))
			) {
				return {
					type: TemplatePartType.EmptyStartTag,
					rawName: null,
					namePrefix: null,
					mainName: null,
					modifiers: null,
					strings: null,
					valueIndices: null,
					node: part.node,
					attr: null,
					start: temOffset,
					end: temOffset,
				}
			}
		}

		return part
	}

	private findPartAt(temOffset: number): TemplatePart | undefined  {
		for (let part of this.parts) {

			// `|a` not match
			// `a|` match
			if (part.start <= temOffset && part.end >= temOffset) {
				return part
			}
		}

		return undefined
	}

	/** Returns text document of whole template. */
	get document() {
		return this.embedded.getWholeTemplateRegion().document
	}

	/** Transfer a local offset to equivalent local position. */
	localOffsetToPosition(localOffset: number): Position {
		return this.embedded.getWholeTemplateRegion().localOffsetToPosition(localOffset)
	}

	/** Transfer a local position to equivalent local offset. */
	localPositionToOffset(localOffset: Position): number {
		return this.embedded.getWholeTemplateRegion().localPositionToOffset(localOffset)
	}

	/** Check whether a global offset inside current template range. */
	intersectWith(globalStart: number, globalEnd: number): boolean {
		return !(globalEnd < this.globalStart || globalStart > this.globalEnd)
	}

	/** Get node by global offset. */
	getNodeAtOffset(globalOffset: number): TS.Node | undefined {
		return this.helper.getNodeAtOffset(this.node, globalOffset)
	}

	/** Test an original source offset without rounding through template placeholders. */
	isWithinValueRange(gloOffset: number): boolean {
		let ts = this.helper.ts

		let currentNode = this.helper.getNodeAtOffset(this.node, gloOffset)
		if (!currentNode) {
			return false
		}

		// `${a.b|...}` - If mouse is here, within value range.
		if (!ts.isTemplateLiteralToken(currentNode)) {
			return true
		}

		// `${...|}` - If mouse is here, will capture a template tail node, within value range.
		if (ts.isTemplateMiddleOrTemplateTail(currentNode) && currentNode.getStart() === gloOffset) {
			return true
		}

		return false
	}
}
