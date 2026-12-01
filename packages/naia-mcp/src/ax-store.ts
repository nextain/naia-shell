import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface AxWorkItem {
	id: string;
	title: string;
	status: string;
	owner?: string;
	notes?: string;
	updatedAt: number;
}

export interface AxScheduleItem {
	id: string;
	title: string;
	startAt: string;
	endAt?: string;
	status?: string;
	notes?: string;
	updatedAt: number;
}

export interface AxStoreOptions {
	stateDir: string;
	now?: () => number;
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
	await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
	await fs.chmod(tmpPath, 0o600);
	await fs.rename(tmpPath, filePath);
}

export class AxStore {
	private readonly workFile: string;
	private readonly scheduleFile: string;
	private readonly now: () => number;

	private constructor(options: AxStoreOptions) {
		this.workFile = path.join(options.stateDir, "ax-work.json");
		this.scheduleFile = path.join(options.stateDir, "ax-schedule.json");
		this.now = options.now ?? (() => Date.now());
	}

	static async create(options: AxStoreOptions): Promise<AxStore> {
		await fs.mkdir(options.stateDir, { recursive: true, mode: 0o700 });
		return new AxStore(options);
	}

	private async loadItems<T>(filePath: string): Promise<T[]> {
		try {
			const raw = await fs.readFile(filePath, "utf8");
			const parsed = JSON.parse(raw) as { version?: number; items?: T[] };
			if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) {
				return parsed.items;
			}
			return [];
		} catch {
			return [];
		}
	}

	async listWork(filter?: { status?: string }): Promise<AxWorkItem[]> {
		const items = await this.loadItems<AxWorkItem>(this.workFile);
		if (filter?.status) {
			return items.filter((i) => i.status === filter.status);
		}
		return items;
	}

	async upsertWork(input: {
		id?: string;
		title: string;
		status?: string;
		owner?: string;
		notes?: string;
	}): Promise<AxWorkItem> {
		if (!input.title || typeof input.title !== "string" || input.title.trim().length === 0) {
			throw new Error("Work item title is required");
		}
		const items = await this.loadItems<AxWorkItem>(this.workFile);
		const id = input.id?.trim() || crypto.randomUUID();
		const record: AxWorkItem = {
			id,
			title: input.title.trim(),
			status: input.status?.trim() || "todo",
			...(input.owner ? { owner: input.owner } : {}),
			...(input.notes ? { notes: input.notes } : {}),
			updatedAt: this.now(),
		};
		const idx = items.findIndex((i) => i.id === id);
		if (idx >= 0) items[idx] = record;
		else items.push(record);
		await atomicWriteJson(this.workFile, { version: 1, items });
		return record;
	}

	async listSchedule(filter?: { status?: string }): Promise<AxScheduleItem[]> {
		const items = await this.loadItems<AxScheduleItem>(this.scheduleFile);
		if (filter?.status) {
			return items.filter((i) => i.status === filter.status);
		}
		return items;
	}

	async upsertSchedule(input: {
		id?: string;
		title: string;
		startAt: string;
		endAt?: string;
		status?: string;
		notes?: string;
	}): Promise<AxScheduleItem> {
		if (!input.title || typeof input.title !== "string" || input.title.trim().length === 0) {
			throw new Error("Schedule title is required");
		}
		if (!input.startAt || typeof input.startAt !== "string" || input.startAt.trim().length === 0) {
			throw new Error("Schedule startAt is required");
		}
		const items = await this.loadItems<AxScheduleItem>(this.scheduleFile);
		const id = input.id?.trim() || crypto.randomUUID();
		const record: AxScheduleItem = {
			id,
			title: input.title.trim(),
			startAt: input.startAt.trim(),
			...(input.endAt ? { endAt: input.endAt.trim() } : {}),
			...(input.status ? { status: input.status.trim() } : {}),
			...(input.notes ? { notes: input.notes } : {}),
			updatedAt: this.now(),
		};
		const idx = items.findIndex((i) => i.id === id);
		if (idx >= 0) items[idx] = record;
		else items.push(record);
		await atomicWriteJson(this.scheduleFile, { version: 1, items });
		return record;
	}
}
