import type TS from 'typescript'
import {ProjectContext, ts} from '../core'
import {
	buildTypeScriptMirror,
	mapMirrorSpanToOriginal,
	mapOriginalPositionToMirror,
	MirrorCapability,
	MirrorDocument,
} from '../lupos-ts-module'


/** Cached projection of an application source. */
interface MirrorSource {
	/** Real Program revision used to generate this document. */
	revision: number

	/** Revision when the generated snapshot last changed. */
	version: number

	/** Generated mirror document, or null when this file needs no mirror. */
	document: MirrorDocument | null

	/** Generated snapshot, or null when the host supplies the original. */
	snapshot: TS.IScriptSnapshot | null
}


/** Provides a project-wide TypeScript language service over Lupos mirror documents. */
export class MirrorLanguageService {

	/** Mirror sources and their most recent generated snapshots. */
	private readonly sourcesByFile: Map<string, MirrorSource> = new Map()

	/** An idle mirror must not keep an obsolete program alive between requests. */
	private sourcesProgram: WeakRef<TS.Program> | null = null

	/** Monotonic identifier for the current real Program. */
	private revision: number = 0

	/** Mirror host delegating project behavior to tsserver. */
	private readonly host: TS.LanguageServiceHost

	/** TypeScript service operating on mirror snapshots. */
	private readonly service: TS.LanguageService

	/** Real project context supplying current programs and snapshots. */
	private readonly context: ProjectContext

	constructor(context: ProjectContext) {
		this.context = context
		this.host = this.createHost(context.languageServiceHost)
		this.service = ts.createLanguageService(this.host)
	}

	/** Get the mirror TypeScript language service. */
	getTypeScriptService(): TS.LanguageService {
		this.updateSourcesProgram()
		return this.service
	}

	/** Look up the copied expression inside its generated lexical scope. */
	getTemplateType(node: TS.Node) {
		let source = node.getSourceFile()
		let start = node.getStart(source)
		let position = this.mapPosition(source.fileName, start, 'hover')
		if (position === null) {
			return undefined
		}

		let program = this.service.getProgram()
		let file = program?.getSourceFile(source.fileName)
		if (!program || !file) {
			return undefined
		}

		let helper = this.context.helper
		let inner = helper.getNodeAtOffset(file, position)
		let end = position + node.end - start
		for (let copy = inner; copy && copy.end <= end; copy = copy.parent) {
			if (copy.kind === node.kind && copy.getStart(file) === position && copy.end === end) {
				let checker = program.getTypeChecker()
				return {checker, type: checker.getTypeAtLocation(copy)}
			}
		}

		return undefined
	}

	/** Map a real position to a capability-compatible mirror position. */
	mapPosition(fileName: string, position: number, capability: MirrorCapability): number | null {
		let document = this.getDocument(fileName)

		if (document) {
			return mapOriginalPositionToMirror(document, position, capability)
		}

		return this.getRealSourceFile(fileName) ? position : null
	}

	/** Map a mirror span back through the document that owns it. */
	mapSpan(fileName: string, span: TS.TextSpan, capability: MirrorCapability): TS.TextSpan | null {
		let document = this.getDocument(fileName)
		return document
			? mapMirrorSpanToOriginal(document, span, capability)
			: span
	}

	/** Whether a source file has a generated mirror. */
	hasDocument(fileName: string): boolean {
		return !!this.getDocument(fileName)
	}

	/** Get a SourceFile from the current real TypeScript program. */
	getRealSourceFile(fileName: string): TS.SourceFile | undefined {
		return this.context.program.getSourceFile(fileName)
	}

	/** Release both programs without disposing the reusable mirror host. */
	cleanupSemanticCache() {
		this.service.cleanupSemanticCache()
		this.clearSources()
	}

	/** Dispose the secondary TypeScript language service. */
	dispose() {
		this.service.dispose()
		this.clearSources()
	}

	/** Force fresh snapshots and a new mirror revision on the next request. */
	private clearSources() {
		this.sourcesByFile.clear()
		this.sourcesProgram = null
	}

	/** Create an overlay host while retaining tsserver project behavior. */
	private createHost(originalHost: TS.LanguageServiceHost): TS.LanguageServiceHost {
		let host = Object.create(originalHost) as TS.LanguageServiceHost

		// This internal tsserver hook synchronizes only its original service.
		// Hiding it makes the secondary service build its own mirror Program.
		Object.defineProperty(host, 'updateFromProject', {value: undefined})

		host.getScriptSnapshot = fileName => {
			return this.getMirrorSource(fileName)?.snapshot
				?? originalHost.getScriptSnapshot(fileName)
				?? this.getOriginalSnapshot(fileName)
		}
		
		host.getScriptVersion = fileName => {
			let source = this.getMirrorSource(fileName)
			return source?.document ? `lupos:${source.version}` : originalHost.getScriptVersion(fileName)
		}

		if (originalHost.getProjectVersion) {
			host.getProjectVersion = () => `${originalHost.getProjectVersion!()}:${this.revision}`
		}

		return host
	}

	/** Fall back to the original Program for sources without host snapshots. */
	private getOriginalSnapshot(fileName: string): TS.IScriptSnapshot | undefined {
		let sourceFile = this.sourcesProgram?.deref()?.getSourceFile(fileName)
		return sourceFile && ts.ScriptSnapshot.fromString(sourceFile.text)
	}

	/** Rebuild with current types, reusing the snapshot and version when its text matches. */
	private getMirrorSource(fileName: string): MirrorSource | undefined {
		let program = this.sourcesProgram?.deref()
		let sourceFile = program?.getSourceFile(fileName)
		if (!program || !sourceFile || !isMirrorableSourceFile(program, sourceFile)) {
			return undefined
		}

		let canonicalName = this.canonicalize(sourceFile.fileName)
		// A tagged template requires a backtick. Avoid analyzing ordinary TypeScript files.
		if (!sourceFile.text.includes('`')) {
			this.sourcesByFile.delete(canonicalName)
			return undefined
		}

		let cached = this.sourcesByFile.get(canonicalName)

		if (cached?.revision === this.revision) {
			return cached
		}

		// A component edit can change generated code in an otherwise unchanged template file.
		let document = buildTypeScriptMirror(ts, program, sourceFile)
		if (cached && document?.mirrorText === cached.document?.mirrorText) {
			cached.revision = this.revision
			cached.document = document
			return cached
		}

		let source: MirrorSource = {
			revision: this.revision,
			version: this.revision,
			document,
			snapshot: document && ts.ScriptSnapshot.fromString(document.mirrorText),
		}

		this.sourcesByFile.set(canonicalName, source)
		return source
	}

	/** Get the mirror document for a file in the current real Program. */
	private getDocument(fileName: string): MirrorDocument | null {
		this.updateSourcesProgram()
		return this.getMirrorSource(fileName)?.document ?? null
	}

	/** Synchronize versions and remove sources that have left the real Program. */
	private updateSourcesProgram() {
		let program = this.context.program
		if (program === this.sourcesProgram?.deref()) {
			return
		}

		this.sourcesProgram = new WeakRef(program)
		this.revision++

		let currentFiles = new Set(
			program.getSourceFiles().map(sourceFile => this.canonicalize(sourceFile.fileName))
		)

		for (let fileName of this.sourcesByFile.keys()) {
			if (!currentFiles.has(fileName)) {
				this.sourcesByFile.delete(fileName)
			}
		}
	}

	/** Canonicalize a filename using the real project host policy. */
	private canonicalize(fileName: string): string {
		let canonicalize = this.context.languageServiceHost.useCaseSensitiveFileNames?.()
			? (value: string) => value
			: (value: string) => value.toLowerCase()

		return canonicalize(ts.sys.resolvePath(fileName)).replace(/\\/g, '/')
	}
}


/** Whether a source belongs to the application and may require a mirror. */
export function isMirrorableSourceFile(program: TS.Program, sourceFile: TS.SourceFile): boolean {
	return !sourceFile.isDeclarationFile
		&& !program.isSourceFileDefaultLibrary(sourceFile)
		&& !program.isSourceFileFromExternalLibrary(sourceFile)
}
