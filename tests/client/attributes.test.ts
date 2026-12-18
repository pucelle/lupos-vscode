import {describe, expect, it} from 'vitest'
import attributes from '../../syntaxes/lupos-attribute.json'


describe('Lupos attribute highlighting', () => {
	it.each([
		['@@click', '@@', 'click', ''],
		['@slide:translate.once', '@', 'slide:translate', '.once'],
		['@transition-enter-started', '@', 'transition-enter-started', ''],
		['@click.Ctrl+Shift+.left', '@', 'click', '.Ctrl+Shift+.left'],
		['?:on.up', '?:', 'on', '.up'],
		[':props', ':', 'props', ''],
	])('keeps the name and modifiers separate in %s', (attribute, prefix, name, modifiers) => {
		let pattern = attributes.patterns.find(item => item.name?.includes(prefix.startsWith('@') ? '.event.' : '.binding.'))
		let match = new RegExp(pattern!.begin!).exec(' ' + attribute + '=${value}')
		expect(match?.slice(1)).toEqual([prefix, name, modifiers])
	})
})
