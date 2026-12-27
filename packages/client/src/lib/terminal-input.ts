export type TerminalModifier = "ctrl" | "alt";
export type TerminalQuickKey =
	| "esc"
	| "tab"
	| "enter"
	| "arrow-up"
	| "arrow-down"
	| "arrow-left"
	| "arrow-right";

const BASE_SEQUENCES: Record<TerminalQuickKey, string> = {
	esc: "\u001b",
	tab: "\t",
	enter: "\r",
	"arrow-up": "\u001b[A",
	"arrow-down": "\u001b[B",
	"arrow-left": "\u001b[D",
	"arrow-right": "\u001b[C",
};

const ARROW_DIRECTIONS: Record<
	"arrow-up" | "arrow-down" | "arrow-left" | "arrow-right",
	string
> = {
	"arrow-up": "A",
	"arrow-down": "B",
	"arrow-right": "C",
	"arrow-left": "D",
};

export function terminalSequenceForKey(
	key: TerminalQuickKey,
	modifier: TerminalModifier | null,
): string {
	if (modifier && key.startsWith("arrow-")) {
		const modCode = modifier === "ctrl" ? "5" : "3";
		const dir = ARROW_DIRECTIONS[key as keyof typeof ARROW_DIRECTIONS];
		return `\u001b[1;${modCode}${dir}`;
	}
	return BASE_SEQUENCES[key];
}

export function terminalControlCharacter(value: string): string | null {
	const ch = value[0]?.toUpperCase();
	if (!ch || ch < "A" || ch > "Z") return null;
	return String.fromCharCode(ch.charCodeAt(0) & 0b11111);
}

export function applyTerminalModifier(
	value: string,
	modifier: TerminalModifier,
): string {
	if (!value) return value;
	if (modifier === "ctrl") return terminalControlCharacter(value) ?? value;
	return value.length === 1 && value !== "\u001b" ? `\u001b${value}` : value;
}
