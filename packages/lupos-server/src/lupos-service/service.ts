import type TS from 'typescript'
import {WorkSpaceAnalyzer} from './analyzer/analyzer'
import {LuposCompletion} from './completion'
import {getPaintEvents} from './paint-completion'
import {getPaintModifiers} from './helpers/template-suggestions'
import {makeQuickInfo} from './helpers/quick-info-converter'
import {LuposQuickInfo} from './quick-info'
import {ProjectContext, ts} from '../core'
import {Template} from '../template-service'
import {
	DiagnosticModifier,
	getTemplatePartPieceAt,
	TemplateDiagnostics,
	TemplatePartPieceType,
	TemplatePartType,
} from '../lupos-ts-module'
import {LuposCodeFixes} from './code-fixes'


/** Provide lupos language service for a single. */
export class LuposService {

	/** Shared project context. */
	readonly context: ProjectContext

	/** Program owning the current analyzer and feature services. */
	private program: TS.Program

	/** Current workspace analyzer. */
	private analyzer!: WorkSpaceAnalyzer

	/** Template completion provider. */
	private completion!: LuposCompletion

	/** Template quick-info provider. */
	private quickInfo!: LuposQuickInfo

	/** Structural template diagnostic provider. */
	private diagnostics!: TemplateDiagnostics

	/** Lupos-specific code-fix provider. */
	private codeFixes!: LuposCodeFixes

	/** Program revision already loaded into the workspace analyzer. */
	private analyzedProgram: TS.Program | null = null

	constructor(context: ProjectContext) {
		this.context = context
		this.program = context.program
		this.initializeServices()
	}

	/** Recreate analyzer-backed services for the current Program and checker. */
	private initializeServices() {
		this.analyzer = new WorkSpaceAnalyzer(this.context)
		this.completion = new LuposCompletion(this.analyzer)
		this.quickInfo = new LuposQuickInfo()
		this.diagnostics = new TemplateDiagnostics(this.analyzer)
		this.codeFixes = new LuposCodeFixes(this.analyzer)
	}

	/** Make sure to reload changed source files. */
	private beFresh(template?: Template) {
		let program = this.context.program
		if (program !== this.program) {
			this.program = program
			this.analyzedProgram = null
			this.initializeServices()
		}

		if (template?.tagName === 'paint' || this.analyzedProgram === program) {
			return
		}

		this.analyzer.update()
		this.analyzedProgram = program
	}

	getCompletionInfo(template: Template, temOffset: number): TS.CompletionInfo | undefined {
		let part = template.getPartAt(temOffset)
		if (!part) {
			return undefined
		}

		let piece = getTemplatePartPieceAt(part, temOffset)
		if (!piece) {
			return undefined
		}

		this.beFresh(template)

		return this.completion.getCompletionInfo(part, piece, template)
	}

	getCompletionEntryDetails(template: Template, temOffset: number, name: string): TS.CompletionEntryDetails | undefined {
		let part = template.getPartAt(temOffset)
		if (!part) {
			return undefined
		}

		let piece = getTemplatePartPieceAt(part, temOffset)
		if (!piece) {
			return undefined
		}

		this.beFresh(template)

		return this.completion.getCompletionEntryDetails(part, piece, template, name)
	}

	getQuickInfo(template: Template, temOffset: number): TS.QuickInfo | undefined {
		let part = template.getPartAt(temOffset)
		if (!part) {
			return undefined
		}

		let piece = getTemplatePartPieceAt(part, temOffset)
		if (!piece) {
			return undefined
		}

		if (template.tagName === 'paint') {
			if (part.type === TemplatePartType.Event && piece.type === TemplatePartPieceType.Name) {
				let event = getPaintEvents(template, part).find(item => item.name === part.mainName)
				return makeQuickInfo(event, part, piece)
			}

			if (piece.type === TemplatePartPieceType.Modifier) {
				let modifiers = getPaintModifiers(template, part, piece)

				return makeQuickInfo(modifiers.find(item => item.name === piece.name), part, piece)
			}

			return part.type === TemplatePartType.FlowControl ? this.quickInfo.getQuickInfo(part, piece) : undefined
		}

		this.beFresh()

		if (part.type === TemplatePartType.Event && piece.type === TemplatePartPieceType.Name) {
			let event = this.analyzer.getTemplateEvent(part, template)
			if (event) {
				let type = template.helper.types.typeOf(event.nameNode)
				let detail = template.context.typeChecker.typeToString(type)
				return makeQuickInfo({...event, detail}, part, piece)
			}
		}

		return this.quickInfo.getQuickInfo(part, piece)
	}

	/** Get a component event definition that TypeScript cannot infer from the mirror string argument. */
	getEventDefinition(template: Template, temOffset: number): TS.DefinitionInfoAndBoundSpan | undefined {
		let part = template.getPartAt(temOffset)
		if (!part || part.type !== TemplatePartType.Event) {
			return undefined
		}

		let piece = getTemplatePartPieceAt(part, temOffset)
		if (!piece || piece.type !== TemplatePartPieceType.Name) {
			return undefined
		}

		this.beFresh(template)

		let event
		if (template.tagName === 'paint') {
			event = getPaintEvents(template, part).find(item => item.name === part.mainName)
		}
		else {
			event = this.analyzer.getTemplateEvent(part, template)
		}

		if (!event?.nameNode) {
			return undefined
		}

		let nameNode = event.nameNode
		let sourceFile = nameNode.getSourceFile()

		return {
			definitions: [{
				fileName: sourceFile.fileName,
				textSpan: {
					start: nameNode.getStart(sourceFile),
					length: nameNode.getWidth(sourceFile),
				},
				kind: ts.ScriptElementKind.functionElement,
				name: event.name,
				containerName: sourceFile.fileName,
				containerKind: ts.ScriptElementKind.scriptElement,
			}],
			textSpan: {
				start: template.localOffsetToGlobal(piece.start),
				length: piece.end - piece.start,
			},
		}
	}

	modifyDiagnostics(template: Template, modifier: DiagnosticModifier) {
		this.beFresh()
		this.diagnostics.diagnoseHTMLSyntax(template, modifier)
		this.diagnostics.diagnoseFunctionContextTemplate(template, modifier)
		this.diagnostics.diagnose(template.parts, template, modifier)
	}

	getCodeFixesAtPosition(template: Template, temOffset: number, errorCodes: ReadonlyArray<number>): TS.CodeFixAction[] | undefined {
		let part = template.getPartAt(temOffset)
		if (!part) {
			return undefined
		}

		let piece = getTemplatePartPieceAt(part, temOffset)
		if (!piece) {
			return undefined
		}

		this.beFresh()

		return this.codeFixes.getCodeFixes(part, piece, template, errorCodes)
	}
}
