export const PULIP_VOICE_IDS = {
	pulip: 0,
	seori: 1,
	baram: 2,
} as const;

export type PulipVoiceName = keyof typeof PULIP_VOICE_IDS;

export const DEFAULT_PULIP_VOICE: PulipVoiceName = "baram";
