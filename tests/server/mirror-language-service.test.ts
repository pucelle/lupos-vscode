import {describe, expect, it, vi} from 'vitest'
import ts from 'typescript'
import {setGlobalContext, type ProjectContext} from '../../packages/lupos-server/src/core'
import {MirrorService} from '../../packages/lupos-server/src/mirror-service'
import {
	isMirrorableSourceFile,
	MirrorLanguageService,
} from '../../packages/lupos-server/src/mirror-service/mirror-language-service'
import {createTestLanguageService, diagnosticMessages} from './language-service'


/** Find diagnostics containing a stable portion of their flattened message. */
function findDiagnostic(diagnostics: readonly ts.Diagnostic[], message: string) {
	return diagnostics.find(diagnostic => {
		return ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').includes(message)
	})
}

/** Private mirror state inspected to verify retained source lifetimes. */
interface MirrorCacheState {
	sourcesByFile: Map<string, unknown>
}


describe('server mirror language service', {timeout: 15_000}, () => {
	it('only mirrors application source files', () => {
		let applicationSource = ts.createSourceFile('C:/project/main.ts', '', ts.ScriptTarget.ESNext)
		let declarationSource = ts.createSourceFile('C:/project/types.d.ts', '', ts.ScriptTarget.ESNext)
		let defaultLibrarySource = ts.createSourceFile('C:/typescript/lib/lib.esnext.d.ts', '', ts.ScriptTarget.ESNext)
		let externalSource = ts.createSourceFile('C:/project/node_modules/example/index.js', '', ts.ScriptTarget.ESNext)
		let program = {
			isSourceFileDefaultLibrary(sourceFile: ts.SourceFile) {
				return sourceFile === defaultLibrarySource
			},
			isSourceFileFromExternalLibrary(sourceFile: ts.SourceFile) {
				return sourceFile === externalSource
			},
		} as ts.Program

		expect(isMirrorableSourceFile(program, applicationSource)).toBe(true)
		expect(isMirrorableSourceFile(program, declarationSource)).toBe(false)
		expect(isMirrorableSourceFile(program, defaultLibrarySource)).toBe(false)
		expect(isMirrorableSourceFile(program, externalSource)).toBe(false)
	})

	it('does not retain non-mirrorable sources and releases stale sources', () => {
		setGlobalContext(ts)

		let applicationSource = ts.createSourceFile('C:/project/main.ts', '', ts.ScriptTarget.ESNext)
		let declarationSource = ts.createSourceFile('C:/project/types.d.ts', '', ts.ScriptTarget.ESNext)
		let externalSource = ts.createSourceFile('C:/project/node_modules/example/index.js', '', ts.ScriptTarget.ESNext)
		let sourceFiles = [applicationSource, declarationSource, externalSource]
		let program = makeProgram(sourceFiles, externalSource)
		let host: ts.LanguageServiceHost = {
			getCompilationSettings: () => ({}),
			getCurrentDirectory: () => 'C:/project',
			getDefaultLibFileName: options => ts.getDefaultLibFilePath(options),
			getScriptFileNames: () => [],
			getScriptSnapshot: () => undefined,
			getScriptVersion: () => '0',
			useCaseSensitiveFileNames: () => false,
		}
		let context = {
			languageServiceHost: host,
			get program() {
				return program
			},
		} as unknown as ProjectContext
		let mirror = new MirrorLanguageService(context)
		let cache = (mirror as unknown as MirrorCacheState).sourcesByFile

		expect(mirror.hasDocument(declarationSource.fileName)).toBe(false)
		expect(mirror.hasDocument(externalSource.fileName)).toBe(false)
		expect(cache.size).toBe(0)

		cache.set('c:/project/main.ts', {})
		program = makeProgram([declarationSource, externalSource], externalSource)
		mirror.hasDocument(declarationSource.fileName)

		expect(cache.size).toBe(0)

		cache.set('c:/project/main.ts', {})
		mirror.cleanupSemanticCache()
		expect(cache.size).toBe(0)

		cache.set('c:/project/main.ts', {})
		mirror.dispose()

		expect(cache.size).toBe(0)
	})

	it('does not start mirror completion for template markup', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component {}
			const view = html\`<Ca>\``
		let mirrorCompletion = vi.spyOn(MirrorService.prototype, 'getCompletionsAtPosition')

		let {service, fileName} = createTestLanguageService(source)
		let position = source.indexOf('<Ca>') + 3
		let completion = service.getCompletionsAtPosition(fileName, position, {})

		expect(completion?.entries.map(entry => entry.name)).toContain('Card')
		expect(mirrorCompletion).not.toHaveBeenCalled()

		mirrorCompletion.mockRestore()
	})

	it('builds a mirror program with the internal tsserver project hook', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const view = html\`<Card .count=\${"wrong"} />\``

		let harness = createTestLanguageService(source)
		harness.service.getProgram()

		Object.assign(harness.host, {
			updateFromProject() {},
		})

		let position = source.indexOf('.count') + 3
		let messages = diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName))

		expect(messages.some(message => message.includes("Type 'string' is not assignable to type 'number'")))
			.toBe(true)
		expect(harness.service.getQuickInfoAtPosition(harness.fileName, position)).toBeDefined()
	})

	it('reports and maps component property assignment diagnostics', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const view = html\`<Card .count=\${"wrong"} />\``
			
		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)
		let diagnostic = findDiagnostic(diagnostics, "Type 'string' is not assignable to type 'number'")

		expect(diagnostic).toBeDefined()
		expect(diagnostic?.file?.fileName).toBe(fileName)
		expect(diagnostic?.start).toBeGreaterThanOrEqual(source.indexOf('.count'))
		expect(diagnostic?.start).toBeLessThan(source.indexOf(' />'))
	})

	it.each([
		{importText: 'import type {List}', markup: '<List />'},
		{importText: 'import {type List}', markup: '<List></List>'},
	])('reports type-only component imports for $importText', ({importText, markup}) => {
		let source = `import {html} from 'lupos.html'
			${importText} from 'example'
			const view = html\`${markup}\``
		let dependency = `declare module 'example' {
			import {Component} from 'lupos.html'
			export class List extends Component {}
		}`
		let {service, fileName} = createTestLanguageService(source, {
			'C:/project/example.d.ts': dependency,
		})
		let diagnostics = service.getSemanticDiagnostics(fileName)
		let errors = diagnostics.filter(diagnostic => diagnostic.code === 1361)

		expect(errors).toHaveLength(1)
		expect(errors[0]).toMatchObject({
			category: ts.DiagnosticCategory.Error,
			start: source.indexOf('<List') + 1,
			length: 4,
		})
		expect(errors[0].file?.fileName).toBe(fileName)
		expect(ts.flattenDiagnosticMessageText(errors[0].messageText, '\n'))
			.toContain("'List' cannot be used as a value")
	})

	it('allows value component imports without reporting generated constructor errors', () => {
		let source = `import {html} from 'lupos.html'
			import {List} from 'example'
			const view = html\`<List></List>\``
		let dependency = `declare module 'example' {
			import {Component} from 'lupos.html'
			export abstract class List extends Component {
				constructor(required: number)
			}
		}`
		let {service, fileName} = createTestLanguageService(source, {
			'C:/project/example.d.ts': dependency,
		})

		expect(diagnosticMessages(service.getSemanticDiagnostics(fileName))).toEqual([])
	})

	it('reports binding update argument diagnostics', () => {
		let source = `import {html} from 'lupos.html'
			import type {Binding} from 'lupos'
			class Show implements Binding<[boolean]> { update(visible: boolean) {} }
			const view = html\`<div :Show=\${"wrong"} />\``

		let {service, fileName} = createTestLanguageService(source)
		let messages = diagnosticMessages(service.getSemanticDiagnostics(fileName))

		expect(messages.some(message => message.includes("string") && message.includes("boolean")), messages.join('\n'))
			.toBe(true)
	})

	it('reports component event handler diagnostics', () => {
		let source = `import {html, Component} from 'lupos.html'
			interface CardEvents {save: (id: number) => void}
			class Card extends Component<CardEvents> {}
			const view = html\`<Card @save=\${(event: string) => event} />\``

		let {service, fileName} = createTestLanguageService(source)
		let messages = diagnosticMessages(service.getSemanticDiagnostics(fileName))

		expect(messages.some(message => message.includes('(event: string)') && message.includes('number')), messages.join('\n'))
			.toBe(true)
	})

	it('uses mirror contextual typing for interpolation completion', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { options!: {label: string, value: number} }
			const view = html\`<Card .options=\${{la: ''}} />\``

		let {service, fileName} = createTestLanguageService(source)
		let position = source.indexOf('la:') + 2
		let completion = service.getCompletionsAtPosition(fileName, position, {})

		expect(completion?.entries.map(entry => entry.name)).toContain('label')
	})

	it.each(['', 'U', 'Un', 'Unknown'])('completes enum members at a long condition boundary after %s', prefix => {
		let source = `import {html} from 'lupos.html'
			enum QuestSideEnum { Unknown, Alliance, Horde, Both }
			const quest = {} as {side?: QuestSideEnum}
			const view = html\`<lu:if \${quest.side !== undefined && quest.side !== QuestSideEnum.${prefix}}>
				\${quest.side}
			</lu:if>\``
		let {service, fileName} = createTestLanguageService(source)
		let position = source.indexOf('QuestSideEnum.' + prefix + '}') + 'QuestSideEnum.'.length + prefix.length
		let completion = service.getCompletionsAtPosition(fileName, position, {})
		let entry = completion?.entries.find(entry => entry.name === 'Unknown')

		expect(entry).toBeDefined()
		expect(completion?.entries.map(entry => entry.name)).not.toContain('class')

		let details = entry && service.getCompletionEntryDetails(
			fileName,
			position,
			entry.name,
			{},
			entry.source,
			{},
			entry.data
		)

		expect(details?.displayParts?.map(part => part.text).join('')).toContain('QuestSideEnum.Unknown')
	})

	it('returns details for mirror contextual completions', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { options!: {label: string, value: number} }
			const view = html\`<Card .options=\${{la: ''}} />\``

		let {service, fileName} = createTestLanguageService(source)
		let position = source.indexOf('la:') + 2
		let completion = service.getCompletionsAtPosition(fileName, position, {})
		let entry = completion?.entries.find(entry => entry.name === 'label')

		let details = entry && service.getCompletionEntryDetails(
			fileName,
			position,
			entry.name,
			{},
			entry.source,
			{},
			entry.data
		)

		expect(details?.name).toBe('label')
		expect(details?.displayParts?.map(part => part.text).join('')).toContain('label')
	})

	it('returns mirror quick info and both definition APIs for a property', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const view = html\`<Card .count=\${1} />\``

		let {service, fileName} = createTestLanguageService(source)
		let position = source.indexOf('.count') + 3
		let declaration = source.indexOf('count = 0')
		let quickInfo = service.getQuickInfoAtPosition(fileName, position)
		let definitions = service.getDefinitionAtPosition(fileName, position)
		let definitionAndSpan = service.getDefinitionAndBoundSpan(fileName, position)

		expect(quickInfo?.textSpan).toEqual({start: source.indexOf('.count') + 1, length: 5})
		expect(definitions?.map(definition => definition.textSpan.start)).toContain(declaration)
		expect(definitionAndSpan?.definitions?.map(definition => definition.textSpan.start)).toContain(declaration)
	})

	it('refreshes mirror diagnostics after an equal-length edit', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const view = html\`<Card .count=\${"wrong"} />\``

		let harness = createTestLanguageService(source)

		expect(diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName))
			.some(message => message.includes("Type 'string' is not assignable to type 'number'"))).toBe(true)

		harness.update(source.replace('"wrong"', '1234567'))

		expect(diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName))
			.some(message => message.includes("Type 'string' is not assignable to type 'number'"))).toBe(false)
	})

	it('refreshes property targets in an unchanged template when an imported component changes', () => {
		let source = `import {html} from 'lupos.html'
			import {Card} from './card'
			const view = html\`<Card .reAnchor=\${'target'} .href="/" />\``
		let componentFile = 'C:/project/card.ts'
		let component = `import {Component} from 'lupos.html'
			export class Card extends Component { static tagName: 'a' }`
		let harness = createTestLanguageService(source, {[componentFile]: component})
		let message = "Property 'reAnchor' does not exist on type 'HTMLAnchorElement'"
		let position = source.indexOf('.reAnchor') + 1

		expect(findDiagnostic(harness.service.getSemanticDiagnostics(harness.fileName), message)?.code).toBe(2339)

		let updatedComponent = component.replace("tagName: 'a'", "tagName: 'a'; reAnchor = ''")
		harness.update(updatedComponent, componentFile)
		expect(diagnosticMessages(harness.service.getSemanticDiagnostics(harness.fileName))).toEqual([])
		expect(harness.service.getDefinitionAtPosition(harness.fileName, position)).toContainEqual(
			expect.objectContaining({
				fileName: componentFile,
				textSpan: {start: updatedComponent.indexOf('reAnchor'), length: 'reAnchor'.length},
			})
		)

		harness.update(component, componentFile)
		expect(findDiagnostic(harness.service.getSemanticDiagnostics(harness.fileName), message)?.code).toBe(2339)
	})

	it('keeps an ordinary TypeScript diagnostic exactly once in mirrored files', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const native: number = "wrong"
			const view = html\`<Card .count=\${1} />\``

		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		let nativeDiagnostics = diagnostics.filter(diagnostic => {
			return ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
				.includes("Type 'string' is not assignable to type 'number'")
		})

		expect(nativeDiagnostics).toHaveLength(1)
		expect(ts.flattenDiagnosticMessageText(nativeDiagnostics[0].messageText, '\n'))
			.toContain("Type 'string' is not assignable to type 'number'")
	})

	it('maps safe TypeScript code fixes from generated property checks', () => {
		let source = `import {html, Component} from 'lupos.html'
			class Card extends Component { count = 0 }
			const view = html\`<Card ..cout=\${1} />\``

		let {service, fileName} = createTestLanguageService(source)
		let diagnostics = service.getSemanticDiagnostics(fileName)

		let diagnostic = diagnostics.find(diagnostic => {
			return ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n').includes("Property 'cout'")
		})

		expect(diagnostic).toBeDefined()

		let fixes = service.getCodeFixesAtPosition(
			fileName,
			diagnostic!.start!,
			diagnostic!.start! + diagnostic!.length!,
			[diagnostic!.code],
			{},
			{}
		)

		let changes = fixes.flatMap(fix => fix.changes)
			.flatMap(change => change.textChanges)

		expect(changes).toContainEqual({
			span: {start: source.indexOf('cout'), length: 4},
			newText: 'count',
		})
	})
})


/** Make the Program surface needed by mirror cache eligibility and pruning. */
function makeProgram(sourceFiles: ts.SourceFile[], externalSource: ts.SourceFile): ts.Program {
	return {
		getSourceFile(fileName: string) {
			return sourceFiles.find(sourceFile => sourceFile.fileName === fileName)
		},
		getSourceFiles() {
			return sourceFiles
		},
		isSourceFileDefaultLibrary() {
			return false
		},
		isSourceFileFromExternalLibrary(sourceFile: ts.SourceFile) {
			return sourceFile === externalSource
		},
	} as unknown as ts.Program
}
