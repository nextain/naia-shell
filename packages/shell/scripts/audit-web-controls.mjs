// Inventory native controls, ARIA widgets and inline sizing exceptions. Run with
// --details for file:line. A flagged declaration needs browser verification,
// since a shared rule or an associated label can enlarge the final hit area.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const records = [];
const tags = new Set(["input", "select", "button", "textarea", "summary", "a"]);
const roles = new Set(["button", "tab", "checkbox", "radio", "switch", "combobox", "slider", "option", "menuitem"]);
const counts = {};
let files = 0;
function scan(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (/^(?:__tests__|__fixtures__|__mocks__|tests?|fixtures|e2e)$/.test(entry.name)) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			scan(path);
			continue;
		}
		if (!/\.[jt]sx$/.test(path) || /\.(spec|test|stories)\./.test(path)) continue;
		files++;
		const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
		function visit(node) {
			if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
				const tag = node.tagName.getText(source);
				const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute)
					.map((a) => [a.name.getText(source), a.initializer]));
				const literal = (key) => {
					const a = attrs.get(key);
					const value = a && ts.isJsxExpression(a) ? a.expression : a;
					return value && ts.isStringLiteralLike(value) ? value.text : undefined;
				};
				const role = literal("role");
				const type = literal("type");
				const semantic = roles.has(role) || attrs.has("onClick");
				if ((tags.has(tag) || semantic) && !(tag === "input" && type === "hidden")) {
					const kind = roles.has(role) ? "role:" + role : tag === "input"
						? "input:" + (type ?? (attrs.has("type") ? "dynamic" : "text"))
						: tags.has(tag) ? tag : "onClick";
					const style = attrs.get("style")?.getText(source) || "";
					const flags = [];
					for (const [, value] of style.matchAll(/\bfontSize:\s*scaledFontSize\((\d+(?:\.\d+)?)\)/g)) {
						if (Number(value) < 16) flags.push("scaledFontSize=" + value);
					}
					for (const [, prop, val] of style.matchAll(/\b(height|minHeight|width|minWidth|fontSize):\s*["']?(\d+(?:\.\d+)?)(?:px["']|(?=\s*[,}]))/g)) {
						if (Number(val) > 0 && Number(val) < (prop === "fontSize" ? 16 : 44)) flags.push(prop + "=" + val);
					}
					const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
					records.push({ file: relative(root, path), line, kind, tag, flags });
					counts[kind] = (counts[kind] ?? 0) + 1;
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(source);
	}
}
scan(root);
console.log(JSON.stringify({
	files, filesWithControls: new Set(records.map((r) => r.file)).size,
	sites: records.length, inlineCandidates: records.filter((r) => r.flags.length).length,
	counts, records: process.argv.includes("--details") ? records : undefined,
}, null, 2));
