import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
const stubs: Record<string, string> = {
	"virtual:naia-agent-worker":
		'export const createAgentWorker = () => { throw new Error("not used in clock fixture") }',
	"virtual:kiosk-private-slides": "export default { slides: [] }",
	"virtual:ax-embed-css": 'export default ""',
	"@naia-adk/dashboard/embed": "export const AxDashboardEmbed = () => null",
};
export default defineConfig({
	define: {
		__USAGE_VERSION__: '"test"',
		__WEB_VERSION__: '"test"',
		__BUILD_ID__: '"test"',
	},
	plugins: [
		react(),
		{
			name: "clock-fixture-stubs",
			resolveId(id) {
				if (id in stubs) return `\0${id}`;
			},
			load(id) {
				if (id.startsWith("\0") && id.slice(1) in stubs)
					return stubs[id.slice(1)];
			},
		},
	],
	server: { host: "127.0.0.1", port: 4689, strictPort: true },
});
