import {setImmediate} from 'node:timers/promises'
import type TS from 'typescript'
import {describe, expect, it, vi} from 'vitest'
import {MirrorLanguageService} from '../../packages/lupos-server/src/mirror-service/mirror-language-service'
import {createTestLanguageService} from './language-service'


/** Keep the template syntax trees unchanged while a separate file changes. */
const HEADER = "import {html, Component} from 'lupos.html'\nclass Card extends Component { title = '' }\n"
const VIEW = 'html`<Card .title=${"hello"} />`\n'


describe('language service memory', () => {
	it.each(['different files', 'one file'])('releases obsolete programs across templates in %s', async mode => {
		let separate = mode === 'different files'
		let files: Record<string, string> = {}
		let revisions = 5

		for (let i = 0; i < revisions; i++) {
			files[viewFile(i)] = HEADER + VIEW.repeat(separate ? 1 : revisions)
		}

		let {service, update} = createTestLanguageService('export let count = 0', files)
		let programs: WeakRef<TS.Program>[] = []

		// Markup completions bypass the mirror after the initial diagnostic request.
		service.getSemanticDiagnostics(viewFile(0))
		programs.push(new WeakRef(service.getProgram()!))

		for (let i = 0; i < revisions; i++) {
			update('export let count = ' + (i + 1))
			let offset = HEADER.length + (separate ? 0 : i * VIEW.length) + VIEW.indexOf('.title') + 2
			let entries = service.getCompletionsAtPosition(viewFile(i), offset, {})?.entries
			expect(entries?.some(entry => entry.name === 'title')).toBe(true)
			programs.push(new WeakRef(service.getProgram()!))
		}

		await collectGarbage()
		expect(programs.filter(ref => ref.deref())).toHaveLength(1)
		expect(programs.at(-1)!.deref() === service.getProgram()).toBe(true)
		service.dispose()

		/** Select another file or another template within the same file. */
		function viewFile(index: number) {
			return 'C:/project/view' + (separate ? index : 0) + '.ts'
		}
	}, 30000)

	it('releases both programs and the mirror source on cleanup and rebuilds them on demand', async () => {
		let {service, fileName, update} = createTestLanguageService(HEADER + VIEW)
		let position = HEADER.length + VIEW.indexOf('.title') + 2

		try {
			await checkSemanticCleanup(service, fileName)

			// An unchanged project must work again before the next edit.
			expect(service.getSemanticDiagnostics(fileName)).toHaveLength(0)
			let entries = service.getCompletionsAtPosition(fileName, position, {})?.entries
			expect(entries?.some(entry => entry.name === 'title')).toBe(true)

			await checkSemanticCleanup(service, fileName)
			service.cleanupSemanticCache()

			// A changed property type must invalidate the previous mirror.
			update(HEADER.replace("title = ''", 'title = 0') + VIEW)
			expect(service.getSemanticDiagnostics(fileName).map(item => item.code)).toEqual([2322])
			update(HEADER + VIEW)
			expect(service.getSemanticDiagnostics(fileName)).toHaveLength(0)
		}
		finally {
			service.dispose()
		}
	}, 30000)

	it('releases the last program even when the disposed service is still held', async () => {
		let {service, fileName} = createTestLanguageService(HEADER + VIEW)
		service.getSemanticDiagnostics(fileName)
		service.getCompletionsAtPosition(fileName, HEADER.length + VIEW.indexOf('.title') + 2, {})
		let program = new WeakRef(service.getProgram()!)
		service.dispose()

		await collectGarbage()
		expect(!!program.deref()).toBe(false)
		expect(service.dispose).toBeTypeOf('function')
	}, 30000)
})


/** Both programs must be collectible while the service remains usable. */
async function checkSemanticCleanup(service: TS.LanguageService, fileName: string) {
	let programs = trackPrograms(service, fileName)
	service.cleanupSemanticCache()
	await collectGarbage()
	expect(programs.original.deref() === undefined).toBe(true)
	expect(programs.mirror.deref() === undefined).toBe(true)
	expect(programs.source.deref() === undefined).toBe(true)
}


/** Observe the secondary service without retaining either program in the test. */
function trackPrograms(service: TS.LanguageService, fileName: string) {
	let spy = vi.spyOn(MirrorLanguageService.prototype, 'getTypeScriptService')
	try {
		service.getSemanticDiagnostics(fileName)
		let mirror = spy.mock.results[0].value as TS.LanguageService
		let program = mirror.getProgram()!
		return {
			original: new WeakRef(service.getProgram()!),
			mirror: new WeakRef(program),
			source: new WeakRef(program.getSourceFile(fileName)!),
		}
	}
	finally {
		spy.mockRestore()
	}
}


/** WeakRef targets stay alive until the current JavaScript job finishes. */
async function collectGarbage() {
	for (let i = 0; i < 3; i++) {
		await setImmediate()
		global.gc!()
	}
}
