import apps from "./g1d-apps-en";

export default {
	...apps,
	"g1d.hostVoiceDescription": "Synthesize speech on a GPU host you choose: this PC’s engine or a remote Voice Host URL. Supports voice cloning (voice reference / create your own voice).",
} as const;
