import type TS from 'typescript'
import {Template} from './template'
import {ts, ProjectContext, PluginConfig} from '../core'
import {ScopeTree, WeakerPairKeysMap} from '../lupos-ts-module'


/** 
 * It helps to query template at specified position,
 * and make `Template` instances.
 */
export class TemplateProvider {

	readonly context: ProjectContext

	/** Unchanged syntax nodes can outlive the program that supplied their type checker. */
	private readonly templates = new WeakerPairKeysMap<TS.Program, TS.TaggedTemplateExpression, Template>()

	/** Share one scope tree per source within a program. */
	private readonly scopes = new WeakerPairKeysMap<TS.Program, TS.SourceFile, ScopeTree>()

	constructor(context: ProjectContext) {
		this.context = context
	}

	/** Get a Template from specified offset position of source file. */
	getTemplateAt(fileName: string, offset: number): Template | null {
		let sourceFile = this.context.program.getSourceFile(fileName)
		let taggedNode = this.getTaggedNodeAt(fileName, offset)

		if (!sourceFile || !taggedNode) {
			return null
		}

		return this.getOrCreateTemplate(sourceFile, taggedNode)
	}

	/** Get template node, but limit only the literal part. */
	private getTaggedNodeAt(fileName: string, offset: number): TS.TaggedTemplateExpression | null {
		let sourceFile = this.context.program.getSourceFile(fileName)
		let currentNode = sourceFile ? this.context.helper.getNodeAtOffset(sourceFile, offset) : undefined
		if (!currentNode) {
			return null
		}

		// Only the innermost tag owns this literal.
		let taggedNode = this.context.helper.findOutward(currentNode, ts.isTaggedTemplateExpression)

		// Must recheck tag kind.
		if (!taggedNode || offset <= taggedNode.template.getStart() || offset > taggedNode.template.end) {
			return null
		}

		// Check tag name is allowed.
		if (!this.resolveTag(taggedNode.tag)) {
			return null
		}

		return taggedNode
	}

	/** Use the imported name even for aliases and namespace access. */
	private resolveTag(tag: TS.Expression): Template['tagName'] | undefined {
		let {symbol} = this.context.helper
		let imported = symbol.resolveImport(tag)
		if (imported?.moduleName === 'lupos.paint' && imported.memberName === 'paint') {
			return 'paint'
		}

		if (imported && PluginConfig.tags.includes(imported.memberName)
			&& symbol.isImportedFrom(tag, imported.memberName, 'lupos.html')
		) {
			return imported.memberName as Template['tagName']
		}

		return undefined
	}

	/** Reuse parsed markup until the source or its program's type checker changes. */
	private getOrCreateTemplate(source: TS.SourceFile, node: TS.TaggedTemplateExpression) {
		let program = this.context.program
		let template = this.templates.get(program, node)
		if (!template) {
			let scope = this.scopes.get(program, source)
			if (!scope) {
				scope = new ScopeTree(this.context.helper)
				scope.visitSourceFile(source)
				this.scopes.set(program, source, scope)
			}

			let tagName = this.resolveTag(node.tag)!
			template = new Template(tagName, node.template, scope, this.context)
			this.templates.set(program, node, template)
		}

		return template
	}

	/** Get all Template from source file. */
	getAllTemplates(fileName: string, filter?: (tag: Template['tagName']) => boolean): Template[] {
		let sourceFile = this.context.program.getSourceFile(fileName)
		if (!sourceFile) {
			return []
		}

		let taggedNodes = this.context.helper.findAllInward(sourceFile, ts.isTaggedTemplateExpression)
		taggedNodes = taggedNodes.filter(node => {
			let tag = this.resolveTag(node.tag)
			return tag && (!filter || filter(tag))
		})

		return taggedNodes.map(node => this.getOrCreateTemplate(sourceFile, node))
	}
}
