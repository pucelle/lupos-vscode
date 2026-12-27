import type TS from 'typescript'
import * as vscode from 'vscode-languageserver-types'
import {VS2TSTranslator} from './vs-ts-translator'
import {LuposService} from '../lupos-service'
import {Logger, ProjectContext} from '../core'
import {TemplateLanguageService} from './types'
import {Template} from './template'
import {getPaintClosingTag} from './paint-markup'
import {TemplateEmbeddedRegion} from './embedded-region'
import {SharedCSSService, SharedHTMLService} from '../shared-services'
import {DiagnosticModifier, getTemplatePartPieceAt, TemplatePartPieceType, TemplatePartType, TemplateSlotPlaceholder} from '../lupos-ts-module'


/**
 * It helps to route to different templates like html`...` css`...` parts of a ts document,
 * treat them as dependent document, and provides language service for them.
 */
export class TemplateServiceRouter implements TemplateLanguageService {

	readonly context: ProjectContext
	readonly tsService: TS.LanguageService

	/** Analyzer state belongs to the same program as its templates and type checker. */
	private readonly services = new WeakMap<TS.Program, LuposService>()

	constructor(context: ProjectContext) {
		this.context = context
		this.tsService = context.service

		Logger.log('Lupos Plugin Started')
	}

	/** Reuse the analyzer without keeping old or disposed programs alive. */
	private get luposService() {
		let program = this.context.program
		let service = this.services.get(program)
		if (!service) {
			service = new LuposService(this.context)
			this.services.set(program, service)
		}

		return service
	}

	getCompletionsAtPosition(template: Template, temOffset: number, gloOffset: number): TS.CompletionInfo | undefined {
		if (template.tagName === 'paint') {
			if (template.isWithinValueRange(gloOffset)) {
				return undefined
			}

			let info = this.luposService.getCompletionInfo(template, temOffset)
			return info && this.filterAssignedProperties(info, template, temOffset)
		}

		let region = template.embedded.getRegionAt(temOffset)
		let tsCompletions: TS.CompletionInfo = VS2TSTranslator.makeEmptyTSCompletion()

		if (region.languageId === 'html') {
			let luposCompletions = this.luposService.getCompletionInfo(template, temOffset)
			if (luposCompletions) {
				let part = template.getPartAt(temOffset)

				// HTML attribute names are unrelated to a Lupos event or binding.
				if (part && (part.type === TemplatePartType.Event || part.type === TemplatePartType.Binding)
					&& getTemplatePartPieceAt(part, temOffset)?.type !== TemplatePartPieceType.AttrValue
				) {
					return luposCompletions
				}

				tsCompletions.entries.push(...luposCompletions.entries)
			}
		}

		if (!template.isWithinValueRange(gloOffset)) {
			let regOffset = region.templateOffsetToLocal(temOffset)
			let regPosition = region.localOffsetToPosition(regOffset)
			let vsRegionCompletions = this.getHTMLAndCSSCompletionItems(region, regPosition)
			if (vsRegionCompletions) {
				let completions = VS2TSTranslator.translateVSCompletionToTS(vsRegionCompletions, region)
				if (completions) {
					tsCompletions.entries.push(...completions.entries)
				}
			}
		}

		return this.filterAssignedProperties(tsCompletions, template, temOffset)
	}

	/** Exclude other assignments on this tag after combining component and HTML suggestions. */
	private filterAssignedProperties(info: TS.CompletionInfo, template: Template, temOffset: number): TS.CompletionInfo {
		let part = template.getPartAt(temOffset)

		if (!part || part.type !== TemplatePartType.Property
			|| getTemplatePartPieceAt(part, temOffset)?.type !== TemplatePartPieceType.Name
			|| !TemplateSlotPlaceholder.isComponent(part.node.tagName!)
		) {
			return info
		}

		let existingNames = new Set<string>()

		for (let existingPart of template.parts) {
			if (existingPart !== part
				&& existingPart.node === part.node
				&& existingPart.type === TemplatePartType.Property
				&& existingPart.mainName
			) {
				existingNames.add(existingPart.mainName)
			}
		}

		info.entries = info.entries.filter(entry => !existingNames.has(entry.name))
		return info
	}

	getCompletionEntryDetails(template: Template, temOffset: number, gloOffset: number, name: string): TS.CompletionEntryDetails | undefined {
		if (template.tagName === 'paint') {
			return this.luposService.getCompletionEntryDetails(template, temOffset, name)
		}

		let region = template.embedded.getRegionAt(temOffset)

		if (region.languageId === 'html') {
			let luposCompletionDetails = this.luposService.getCompletionEntryDetails(template, temOffset, name)
			if (luposCompletionDetails) {
				return luposCompletionDetails
			}
		}

		if (!template.isWithinValueRange(gloOffset)) {
			let regOffset = region.templateOffsetToLocal(temOffset)
			let regPosition = region.localOffsetToPosition(regOffset)
			let vsCompletions = this.getHTMLAndCSSCompletionItems(region, regPosition)

			let item = vsCompletions?.items.find(x => x.label === name)
			if (item) {
				return VS2TSTranslator.translateVSCompletionToEntryDetailsToTS(item)
			}
		}

		return undefined
	}

	private getHTMLAndCSSCompletionItems(region: TemplateEmbeddedRegion, position: TS.LineAndCharacter) {
		let completions: vscode.CompletionList | undefined

		if (region.languageId === 'html') {
			let htmlDocument = region.htmlDocument!
			completions = SharedHTMLService.doComplete(region.document, position, htmlDocument)
		}
		else if (region.languageId === 'css') {
			let stylesheet = region.stylesheet!
			completions = SharedCSSService.doComplete(region.document, position, stylesheet)
		}

		return completions
	}

	getQuickInfoAtPosition(template: Template, temOffset: number, _gloOffset: number): TS.QuickInfo | undefined {
		if (template.tagName === 'paint') {
			return this.luposService.getQuickInfo(template, temOffset)
		}

		let region = template.embedded.getRegionAt(temOffset)
		let hover: vscode.Hover | null = null
		let regOffset = region.templateOffsetToLocal(temOffset)
		let regPosition = region.localOffsetToPosition(regOffset)

		if (region.languageId === 'html') {
			let tsHover = this.luposService.getQuickInfo(template, temOffset)
			if (tsHover) {
				return tsHover
			}

			let htmlDocument = region.htmlDocument!
			hover = SharedHTMLService.doHover(region.document, regPosition, htmlDocument)
		}
		else if (region.languageId === 'css') {
			let stylesheet = region.stylesheet!
			hover = SharedCSSService.doHover(region.document, regPosition, stylesheet)
		}

		if (hover) {
			return VS2TSTranslator.translateVSHoverToTS(hover, regPosition, region)
		}

		return undefined
	}

	/** Get definitions supplied by template syntax rather than the TypeScript mirror. */
	getDefinitionAtPosition(template: Template, temOffset: number, _gloOffset: number): readonly TS.DefinitionInfo[] | undefined {
		return this.getDefinitionAndBoundSpan(template, temOffset, _gloOffset)?.definitions
	}

	/** Get a definition and template-bound source span for component events. */
	getDefinitionAndBoundSpan(template: Template, temOffset: number, _gloOffset: number): TS.DefinitionInfoAndBoundSpan | undefined {
		if (template.tagName !== 'paint' && template.embedded.getRegionAt(temOffset).languageId !== 'html') {
			return undefined
		}

		return this.luposService.getEventDefinition(template, temOffset)
	}

	getOutliningSpans(template: Template): TS.OutliningSpan[] {
		let region = template.embedded.getWholeTemplateRegion()
		let ranges: vscode.FoldingRange[] = []

		if (region.languageId === 'html') {
			ranges = SharedHTMLService.getFoldingRanges(region.document)
		}
		else if (region.languageId === 'css') {
			ranges = SharedCSSService.getFoldingRanges(region.document)
		}

		return ranges.map(range => VS2TSTranslator.translateOutliningSpanToTS(range, region))
	}

	/** Note diagnostics are located in global origin. */
	modifySemanticDiagnostics(template: Template, modifier: DiagnosticModifier) {
		let wholeRegion = template.embedded.getWholeTemplateRegion()
		let regions = template.embedded.getAllRegions()

		for (let region of regions) {
			if (region.languageId === 'html') {
				this.luposService.modifyDiagnostics(template, modifier)
			}
			else if (region.languageId === 'css') {
				let stylesheet = region.stylesheet!
				let vsDiags = SharedCSSService.doValidation(region.document, stylesheet)
				let tsDiags = VS2TSTranslator.translateVSDiagnosticsToTS(vsDiags, template.sourceFile, region.document, region, template)

				// Means not filter inline style.
				if (region === wholeRegion) {
					tsDiags = this.filterCSSDiagnostics(tsDiags, vsDiags, template)
				}

				for (let diag of tsDiags) {
					modifier.addDiagnostic(diag)
				}
			}
		}
	}

	private filterCSSDiagnostics(tsDiags: TS.Diagnostic[], vsDiags: vscode.Diagnostic[], template: Template) {
		return tsDiags.filter((tsDiag: TS.Diagnostic, index: number) => {
			let vsDiag = vsDiags[index]

			// An independent part: `.a{} ${...}` -> `.a{} _LUPOS_SLOT_INDEX_0_`,
			// Get diagnostic `{` required.
			if (vsDiag.code !== 'css-lcurlyexpected') {
				return true
			}

			let startGlo = tsDiag.start!
			let startTem = template.globalOffsetToLocal(startGlo)
			let content = template.content

			let part = template.parts.findLast(part => {
				return part.type === TemplatePartType.SlottedText
					&& part.start <= startTem
					&& part.end >= startTem
			})

			if (!part) {
				return true
			}

			let valueIndex = part.valueIndices?.findLast(index => index.end <= startTem)
			if (!valueIndex) {
				return true
			}

			// Diagnostic position located after a `$LUPOS_SLOT_INDEX_\d+$`, may place some whitespaces.
			if (/^\s*$/.test(content.slice(valueIndex.end, startTem))) {
				return false
			}

			return true
		})
	}

	/** Note code fixes are located in global origin. */
	getCodeFixesAtPosition(template: Template, gloStart: number, gloEnd: number, errorCodes: ReadonlyArray<number>): TS.CodeFixAction[] {
		if (template.tagName === 'paint') {
			return []
		}

		let region = template.embedded.getWholeTemplateRegion()
		let regStart = region.templateOffsetToLocal(gloStart)
		let regEnd = region.templateOffsetToLocal(gloEnd)
		let regRange = VS2TSTranslator.makeVSRange(regStart, regEnd, region)

		if (region.languageId === 'html') {
			let luposCodeFixes = this.luposService.getCodeFixesAtPosition(template, regStart, errorCodes)
			return luposCodeFixes || []
		}
		else if (region.languageId === 'css') {
			let stylesheet = region.stylesheet!

			let intersectedVSDiagnostics = SharedCSSService.doValidation(region.document, stylesheet)
				.filter(diagnostic => {
					let regDiagStart = region.localPositionToOffset(diagnostic.range.start)
					let regDiagEnd = region.localPositionToOffset(diagnostic.range.end)

					// Whether intersected.
					return Math.max(regDiagStart, regStart) < Math.min(regDiagEnd, regEnd)
				})

			let codeActions = SharedCSSService.doCodeActions(region.document, regRange, {diagnostics: intersectedVSDiagnostics}, stylesheet)

			return VS2TSTranslator.translateVSCodeFixActionsToTS(
				codeActions,
				template.fileName,
				region,
				template
			)
		}

		return []
	}

	getReferencesAtPosition(template: Template, temOffset: number, _gloOffset: number): TS.ReferencedSymbol[] | undefined {
		if (template.tagName === 'paint') {
			return undefined
		}

		let region = template.embedded.getRegionAt(temOffset)
		let regPosition = region.localOffsetToPosition(region.templateOffsetToLocal(temOffset))
		let highlights: vscode.DocumentHighlight[] | undefined

		if (region.languageId === 'html') {
			let htmlDocument = region.htmlDocument!
			highlights = SharedHTMLService.findDocumentHighlights(region.document, regPosition, htmlDocument)
		}
		else if (region.languageId === 'css') {
			let stylesheet = region.stylesheet!
			highlights = SharedCSSService.findDocumentHighlights(region.document, regPosition, stylesheet)
		}

		if (highlights) {
			return VS2TSTranslator.translateVSHighlightsToReferenceSymbol(highlights, template.fileName, regPosition, region)
		}

		return undefined
	}

	getJsxClosingTagAtPosition(template: Template, temOffset: number): TS.JsxClosingTagInfo | undefined {
		if (template.tagName === 'paint') {
			return getPaintClosingTag(template, temOffset)
		}

		let region = template.embedded.getRegionAt(temOffset)
		let regPosition = region.localOffsetToPosition(region.templateOffsetToLocal(temOffset))

		if (region.languageId === 'html') {
			let htmlDocument = region.htmlDocument!
			let tagComplete = SharedHTMLService.doTagComplete(region.document, regPosition, htmlDocument)

			if (!tagComplete) {
				return undefined
			}

			// HTML returned completions having `$0` like snippet placeholders.
			return {
				newText: VS2TSTranslator.removeSnippetPlaceholders(tagComplete),
			}
		}

		return undefined
	}
}
