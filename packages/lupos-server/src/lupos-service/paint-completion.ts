import type TS from 'typescript'
import {ts} from '../core'
import {CompletionItem} from '../complete-data'
import {
	analyzeLuposComponentEvents, getPaintElementInfo, LUPOS_FLOW_CONTROL_TAGS, LUPOS_GESTURE_EVENTS, rendersPaintContent,
	TemplatePart, TemplatePartPiece, TemplatePartPieceType, TemplatePartType,
} from '../lupos-ts-module'
import type {Template} from '../template-service'
import {completeModifiers, getInternalBindings, getPaintModifiers} from './helpers/template-suggestions'
import type {WorkSpaceAnalyzer} from './analyzer'


/** A constructor exported by the application, before resolving its relative import path. */
interface ExportedConstructor {

	/** Value exported by this application module. */
	symbol: TS.Symbol

	/** Source used to resolve a relative import. */
	file: TS.SourceFile
}


/** Paint uses lexical constructors and element members without a DOM host. */
export class PaintCompletion {

	/** Application exports are stable for the lifetime of the analyzer's program. */
	private exports?: ExportedConstructor[]

	/** Reuse the workspace's import path selection. */
	private analyzer: WorkSpaceAnalyzer

	constructor(analyzer: WorkSpaceAnalyzer) {
		this.analyzer = analyzer
	}

	/** Complete only the syntax owned by paint. The mirror handles expressions. */
	getItems(part: TemplatePart, piece: TemplatePartPiece, template: Template): CompletionItem[] {
		let items: CompletionItem[] = []
		let name = part.node.tagName ?? ''
		let prefix = part.mainName ?? ''

		if (piece.type === TemplatePartPieceType.TagName) {
			prefix = name
			items.push(...LUPOS_FLOW_CONTROL_TAGS.filter(tag => tag.name !== 'lu:portal'))
			items.push({name: 'slot', description: 'Project default or named content.'})

			if (!name || /^[A-Z]/.test(name)) {
				items.push(...this.getConstructors(template, name))
			}
		}
		else if (piece.type === TemplatePartPieceType.Name) {
			if (part.type === TemplatePartType.Binding) {
				items.push(...getInternalBindings(part, true), ...this.getConstructors(template, prefix, part))
			}
			else if (part.type === TemplatePartType.Event) {
				items = getPaintEvents(template, part)
			}
			else if (part.type === TemplatePartType.Property) {
				items = this.getProperties(template, part)
			}
			else if (name === 'slot') {
				items.push({name: 'name', description: 'Static name of the slot.'})
			}
			else if (name === 'lu:for') {
				items.push({name: 'key', description: 'Property name or key extractor.'})
			}
			else if (['lu:if', 'lu:keyed', 'lu:switch'].includes(name)) {
				items.push({name: 'cache', description: 'Retain inactive content.'})
			}
			else if (part.node.parent?.tagName) {
				let parent = getPaintElementInfo(template, part.node.parent)
				if (parent.component && parent.declarations.every(node => rendersPaintContent(template, node))) {
					items.push({name: 'slot', description: 'Project into a named slot.'})
				}
			}
		}
		else if (piece.type === TemplatePartPieceType.Modifier) {
			let modifiers = getPaintModifiers(template, part, piece)

			return completeModifiers(modifiers, part, piece)
		}

		return items.filter(item => item.name.toLowerCase().startsWith(prefix.toLowerCase()))
	}

	/** Include inherited fields and setters, excluding read-only and non-public members. */
	private getProperties(template: Template, part: TemplatePart): CompletionItem[] {
		let {checker, types} = getElementTypes(template, part)
		let items: CompletionItem[] = []

		for (let member of types[0]?.getProperties() ?? []) {
			if (!types.every(type => type.getProperty(member.name)?.declarations?.some(isWritable))) {
				continue
			}

			let type = checker.getTypeOfSymbol(member)
			items.push({
				name: member.name,
				description: ts.displayPartsToString(member.getDocumentationComment(checker)),
				detail: checker.typeToString(type),
			})
		}

		return items
	}

	/** Resolve local aliases first, then package and workspace auto-imports. */
	private getConstructors(template: Template, prefix: string, binding?: TemplatePart) {
		let {program, typeChecker: checker} = template.context
		let source = template.sourceFile
		let items: CompletionItem[] = []
		let names = new Set<string>()
		let target = binding && getElementTypes(template, binding)
		let targetType = target?.checker === checker ? target.types[0] : undefined
		let packageExports = getPaintExports(source, checker)
		let element = packageExports.find(symbol => symbol.name === 'PaintElement')
		let base = element && checker.getDeclaredTypeOfSymbol(element)
		let analyzer = this.analyzer

		for (let symbol of checker.getSymbolsInScope(template.node, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)) {
			let declaration = symbol.declarations?.[0]
			if (declaration && !program.isSourceFileDefaultLibrary(declaration.getSourceFile())) {
				add(symbol)
			}
		}

		// Paint provides elements. Custom bindings are supplied by the application.
		if (!binding) {
			for (let symbol of packageExports) {
				add(symbol, 'lupos.paint')
			}
		}

		this.exports ??= this.getWorkspaceExports(program)
		for (let {symbol, file} of this.exports) {
			if (file !== source) {
				add(symbol, file)
			}
		}

		return items

		/** Check the constructor before paying for import resolution or documentation. */
		function add(symbol: TS.Symbol, from?: TS.SourceFile | string) {
			let name = symbol.name
			if (names.has(name) || !name.toLowerCase().startsWith(prefix.toLowerCase())
				|| !binding && !/^[A-Z]/.test(name) || name === 'default'
			) {
				return
			}

			if (!from) {
				names.add(name)
			}

			let declaration = symbol.declarations?.[0]
			if (declaration && ts.isImportSpecifier(declaration)
				&& (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly)
			) {
				return
			}

			let type = checker.getTypeOfSymbolAtLocation(symbol, template.node)
			let matches = type.getConstructSignatures().some(signature =>
				matchesConstructor(checker, signature, base, !!binding, targetType))

			if (!matches) {
				return
			}

			let path = typeof from === 'string' ? from : from && analyzer.exports.getImportPaths(name, from, source)[0]
			names.add(name)
			items.push({
				name,
				infoDescription: path,
				detail: checker.typeToString(type),
				description: ts.displayPartsToString(symbol.getDocumentationComment(checker)),
			})
		}
	}

	/** Scan application modules once without indexing TypeScript or dependency declarations. */
	private getWorkspaceExports(program: TS.Program) {
		let checker = program.getTypeChecker()
		let exports: ExportedConstructor[] = []

		for (let file of program.getSourceFiles()) {
			if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file)) {
				continue
			}

			let module = checker.getSymbolAtLocation(file)
			if (module) {
				for (let symbol of checker.getExportsOfModule(module)) {
					if (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Variable | ts.SymbolFlags.Alias)) {
						exports.push({symbol, file})
					}
				}
			}
		}

		return exports
	}
}


/** Read public exports through the consumer's module resolution, including namespace imports. */
function getPaintExports(source: TS.SourceFile, checker: TS.TypeChecker) {
	for (let statement of source.statements) {
		if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
			&& statement.moduleSpecifier.text === 'lupos.paint'
		) {
			let symbol = checker.getSymbolAtLocation(statement.moduleSpecifier)
			if (symbol) {
				return checker.getExportsOfModule(symbol)
			}
		}
	}

	return []
}


/** Elements are constructed without arguments. Bindings receive a target and receiver. */
function matchesConstructor(
	checker: TS.TypeChecker,
	signature: TS.Signature,
	base: TS.Type | undefined,
	binding: boolean,
	target: TS.Type | undefined
) {
	let result = signature.getReturnType()
	let owner = result.symbol?.valueDeclaration
	let ctor = signature.getDeclaration()
	if (!base || result.flags & ts.TypeFlags.Any
		|| owner && ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Abstract
		|| ctor && ts.getCombinedModifierFlags(ctor) & ts.ModifierFlags.NonPublicAccessibilityModifier
	) {
		return false
	}

	let parameters = signature.getParameters()
	let element = checker.isTypeAssignableTo(result, base)
	if (!binding) {
		return element && parameters.every(isOptional)
	}

	let update = result.getProperty('update')
	return !element && update && checker.getTypeOfSymbol(update).getCallSignatures().length > 0
		&& parameters.slice(2).every(isOptional)
		&& (!target || !parameters.length || checker.isTypeAssignableTo(target, checker.getTypeOfSymbol(parameters[0])))
}


/** Accept defaulted, optional and rest arguments. */
function isOptional(symbol: TS.Symbol) {
	let node = symbol.valueDeclaration
	return node && ts.isParameter(node) && (node.questionToken || node.initializer || node.dotDotDotToken)
}


/** A setter can have a separate getter declaration. */
function isWritable(node: TS.Declaration) {
	let excluded = ts.ModifierFlags.NonPublicAccessibilityModifier | ts.ModifierFlags.Readonly
	return (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)
		|| ts.isSetAccessorDeclaration(node) || ts.isParameter(node))
		&& !ts.isPrivateIdentifier(node.name) && !(ts.getCombinedModifierFlags(node) & excluded)
}


/** Keep dynamic element types with the checker that inferred their loop variables. */
function getElementTypes(template: Template, part: TemplatePart) {
	let {index, declarations} = getPaintElementInfo(template, part.node)
	let checker = index === null
		? template.context.typeChecker
		: template.helper.types.getMirroredTypeChecker(template.valueNodes[index])
	let types = declarations.map(node => checker.getTypeAtLocation(node))
	return {checker, types, declarations}
}


/** The instantiated EventFirer.on handler E[K] also exposes inline and inherited event maps. */
export function getPaintEvents(template: Template, part: TemplatePart) {
	let {checker, types, declarations} = getElementTypes(template, part)
	let events: (CompletionItem & {nameNode?: TS.Node})[] = []

	for (let type of types) {
		let on = type.getProperty('on')
		let signature = on && checker.getTypeOfSymbol(on).getCallSignatures()[0]
		let handler = signature?.getParameters()[1]
		let input = handler && checker.getTypeOfSymbol(handler)
		if (!input || !(input.flags & ts.TypeFlags.IndexedAccess)) {
			continue
		}

		for (let symbol of (input as TS.IndexedAccessType).objectType.getProperties()) {
			let handler = checker.getTypeOfSymbol(symbol)
			let declaration = symbol.valueDeclaration ?? getMappedEventDeclaration(checker, symbol.name, handler)
			let nameNode = declaration && (ts.isPropertySignature(declaration) || ts.isMethodSignature(declaration))
				? declaration.name
				: undefined

			// Mapped gesture event types expose the handler without a property declaration.
			let description = ts.displayPartsToString(symbol.getDocumentationComment(checker))
			events.push({
				name: symbol.name,
				nameNode,
				description: description || LUPOS_GESTURE_EVENTS.find(item => item.name === symbol.name)?.description || '',
				detail: checker.typeToString(handler),
			})
		}
	}

	return events.length ? events : declarations.flatMap(node => analyzeLuposComponentEvents(node, template.helper))
}


/** Trace EventsFor<E> through its Events[K] conditional to the original gesture declaration. */
function getMappedEventDeclaration(checker: TS.TypeChecker, name: string, handler: TS.Type) {
	let conditional = handler.getCallSignatures()[0]?.getDeclaration()?.parent
	if (conditional && ts.isConditionalTypeNode(conditional) && ts.isIndexedAccessTypeNode(conditional.checkType)) {
		let events = checker.getTypeFromTypeNode(conditional.checkType.objectType)
		return events.getProperty(name)?.valueDeclaration
	}

	return undefined
}
