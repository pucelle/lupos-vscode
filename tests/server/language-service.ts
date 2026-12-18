import ts from 'typescript'
import pluginFactory from '../../packages/lupos-server/src/index'


/** Shared contracts and the HTML runtime exposed to virtual consumer projects. */
const LUPOS_TYPES = `
declare module 'lupos' {
	export interface Binding<A extends any[] = any[]> {
		update?(...values: A): void
	}
	export interface Part {
		afterConnectCallback(param: number): void
		beforeDisconnectCallback(param: number): Promise<void> | void
	}
	export class PropsBindingBase<T> {
		update(properties: Partial<T> | null | undefined): void
	}
	export class CompiledTemplateResult<M> {
		readonly maker: M
		readonly values: readonly unknown[]
		readonly context: unknown
	}
}

declare module 'lupos.html' {
	import {Binding, Part, PropsBindingBase} from 'lupos'

	export function html(strings: TemplateStringsArray, ...values: unknown[]): unknown
	export function svg(strings: TemplateStringsArray, ...values: unknown[]): unknown
	export function css(strings: TemplateStringsArray, ...values: unknown[]): unknown
	export class EventFirer<Events = {}> {
		on<K extends keyof Events>(name: K, handler: Events[K], context?: unknown): void
	}
	export class Component<Events = {}> extends EventFirer<Events> {
		el: HTMLElement
	}
	export class PropsBinding<T> extends PropsBindingBase<T> {
		constructor(element: T)
	}
	interface GestureEvents {
		tap: (event: TouchEvent) => void
		'slide:translate': (event: TouchEvent, moves: {x: number, y: number}) => void
	}
	type EventTypeMixed = keyof GlobalEventHandlersEventMap | keyof GestureEvents
	type EventHandlerMixed<K> = K extends keyof GestureEvents ? GestureEvents[K]
		: K extends keyof GlobalEventHandlersEventMap ? (event: GlobalEventHandlersEventMap[K]) => void : never
	export class OnBinding implements Binding, Part {
		constructor(element: Element, context: unknown)
		update<K extends EventTypeMixed>(name: K, handler: EventHandlerMixed<K> | null, options?: object, modifiers?: string[]): void
		afterConnectCallback(): void
		beforeDisconnectCallback(): void
	}
}
`

export interface TestLanguageService {
	fileName: string
	host: ts.LanguageServiceHost
	service: ts.LanguageService
	update(text: string, fileName?: string): void
	read(fileName?: string): string
}

export function createTestLanguageService(text: string, extraFiles: Record<string, string> = {}): TestLanguageService {
	let fileName = 'C:/project/main.ts'
	let typesFileName = 'C:/project/lupos-html.d.ts'
	let files = new Map([
		[fileName, {text, version: 0}],
		[typesFileName, {text: LUPOS_TYPES, version: 0}],
		...Object.entries(extraFiles).map(([name, fileText]) => [name, {text: fileText, version: 0}] as const),
	])
	let options: ts.CompilerOptions = {
		module: ts.ModuleKind.CommonJS,
		moduleResolution: ts.ModuleResolutionKind.Node10,
		strict: true,
		target: ts.ScriptTarget.ES2022,
	}
	let host: ts.LanguageServiceHost = {
		getCompilationSettings: () => options,
		getCurrentDirectory: () => 'C:/project',
		getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
		getScriptFileNames: () => [...files.keys()],
		getScriptSnapshot: name => {
			let file = files.get(name)
			if (file) return ts.ScriptSnapshot.fromString(file.text)
			let diskText = ts.sys.readFile(name)
			return diskText === undefined ? undefined : ts.ScriptSnapshot.fromString(diskText)
		},
		getScriptVersion: name => String(files.get(name)?.version ?? 0),
		fileExists: name => files.has(name) || ts.sys.fileExists(name),
		readFile: name => files.get(name)?.text ?? ts.sys.readFile(name),
		readDirectory: ts.sys.readDirectory,
	}
	let rawService = ts.createLanguageService(host)
	let logger = {info() {}} as ts.server.Logger
	let info = {
		languageService: rawService,
		languageServiceHost: host,
		serverHost: ts.sys,
		project: {projectService: {logger}},
	} as ts.server.PluginCreateInfo
	let service = pluginFactory({typescript: ts}).create(info)

	return {
		fileName,
		host,
		service,
		update(newText, name = fileName) {
			let file = files.get(name)!
			file.text = newText
			file.version++
		},
		read(name = fileName) {
			return files.get(name)!.text
		},
	}
}

export function diagnosticMessages(diagnostics: readonly ts.Diagnostic[]) {
	return diagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
}
