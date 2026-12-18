import type {CompletionItem} from '../../complete-data'
import {
	GESTURE_MODIFIERS, getBindingModifierCompletionItems, getPaintBindingArguments, getPaintEventModifiers, getPaintModifierGroup,
	isGestureEventName, isPaintBinding,
	LUPOS_DOM_EVENT_CATEGORIES, LUPOS_DOM_EVENT_MODIFIERS, LUPOS_KNOWN_INTERNAL_BINDINGS, PAINT_INTERNAL_BINDINGS,
	TemplatePart, TemplatePartPiece, TemplatePartType,
} from '../../lupos-ts-module'
import type {Template} from '../../template-service'


/** Built-ins are provided by the compiler even without a local import. */
export function getInternalBindings(part: TemplatePart, paint: boolean): CompletionItem[] {
	let bindings = paint ? PAINT_INTERNAL_BINDINGS : LUPOS_KNOWN_INTERNAL_BINDINGS
	let conditional = part.namePrefix === '?:'
	let hasProps = part.node.attrs?.some(attr =>
		attr !== part.attr && (attr.name === ':props' || attr.name === '?:props'))

	return Object.entries(bindings)
		.filter(([name, binding]) => {
			if (name === 'props') {
				return !hasProps
			}

			return !conditional || (paint ? name !== 'ref' : binding.implementsPart)
		})
		.map(([name, binding]) => ({name, description: binding.name}))
}


/** Resolve modifiers for both static events and dynamic paint bindings. */
export function getPaintModifiers(template: Template, part: TemplatePart, piece: TemplatePartPiece) {
	let name = part.mainName!

	if (part.type === TemplatePartType.Event) {
		return getPaintEventModifiers(name)
	}

	if (part.type !== TemplatePartType.Binding) {
		return []
	}

	if (name === 'on') {
		let value = template.getPartUniqueValue(part)
		let event = value && getPaintBindingArguments(template, value)[Number(part.namePrefix === '?:')]
		let type = event && template.helper.types.getMirroredType(event)
		let members = type?.isUnion() ? type.types : [type]
		let groups = members.map(member => getPaintEventModifiers(member?.isStringLiteral() ? member.value : undefined))

		return groups[0].filter(item => groups.every(group => group.some(other => other.name === item.name)))
	}

	if (name === 'ref' && !part.node.attrs?.some(attr =>
		attr.nameStart < part.attr!.nameStart && isPaintBinding(attr.name) && !/^\??:ref(?:\.|$)/.test(attr.name)
	)) {
		return []
	}

	let existing = part.modifiers!.filter((_, index) => index !== piece.modifierIndex)
	return getBindingModifierCompletionItems(name, existing, null)
		.filter(item => name !== 'ref' || item.name === 'binding')
}


/** Offer modifiers for the current event, excluding conflicting filters on the same listener. */
export function completeModifiers(items: CompletionItem[], part: TemplatePart, piece: TemplatePartPiece) {
	let existing = part.modifiers!.filter((_, index) => index !== piece.modifierIndex).map(getPaintModifierGroup)
	let prefix = piece.name.toLowerCase()

	return items.filter(item => item.name.toLowerCase().startsWith(prefix)
		&& !existing.includes(getPaintModifierGroup(item.name)))
}


/** DOM registration options do not apply to gestures or component emitters. */
export function getHTMLEventModifiers(name: string, emitter = false): CompletionItem[] {
	let {global} = LUPOS_DOM_EVENT_MODIFIERS

	if (emitter) {
		return []
	}

	if (name && isGestureEventName(name)) {
		return global.filter(item => GESTURE_MODIFIERS.includes(item.name))
	}

	let category = LUPOS_DOM_EVENT_CATEGORIES[name]
	return category ? [...global, ...LUPOS_DOM_EVENT_MODIFIERS[category]] : global
}
