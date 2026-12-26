import { useEffect, useState } from "react";
import { t } from "../lib/i18n";

type ConsentSetting = {
	email: boolean;
	title: string;
	description: string;
	notice: string;
	withdrawTitle: string;
	withdrawDescription: string;
	withdraw: string;
	cancel: string;
	saved: string;
	failed: string;
};

const endpoint = "/api/consent/marketing";

export function MarketingEmailSettings({ locale }: { locale: string }) {
	const [setting, setSetting] = useState<ConsentSetting | null>(null);
	const [state, setState] = useState<"loading" | "failed" | "ready" | "confirm" | "saving">("loading");
	const [message, setMessage] = useState("");
	const [revision, setRevision] = useState(0);

	useEffect(() => {
		const abort = new AbortController();
		setState("loading");
		setMessage("");
		setSetting(null);
		void fetch(endpoint + "?lang=" + encodeURIComponent(locale), {
			cache: "no-store",
			mode: "same-origin",
			signal: abort.signal,
		}).then(async (response) => {
			if (!response.ok) throw new Error();
			const data = await response.json();
			if (typeof data?.email !== "boolean" || !data.title || !data.withdrawDescription) throw new Error();
			if (!abort.signal.aborted) {
				setSetting(data);
				setState("ready");
			}
		}).catch(() => {
			if (!abort.signal.aborted) setState("failed");
		});
		return () => abort.abort();
	}, [locale, revision]);

	async function save(email: boolean) {
		if (!setting || state === "saving" || (!email && state !== "confirm")) return;
		setState("saving");
		setMessage("");
		try {
			const result = await fetch(endpoint, {
				method: "POST",
				mode: "same-origin",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email, source: "settings" }),
			});
			const data = await result.json();
			if (!result.ok || data?.ok !== true || data.marketing_email !== email) throw new Error();
			setSetting({ ...setting, email });
			setMessage(setting.saved);
		} catch {
			setMessage(setting.failed);
		} finally {
			setState("ready");
		}
	}

	if (!setting) {
		return state === "failed" ? (
			<div className="settings-field">
				<p role="alert">{t("settings.loadFailed")}</p>
				<button type="button" className="voice-preview-btn" onClick={() => setRevision(revision + 1)}>
					{t("progress.refresh")}
				</button>
			</div>
		) : <p role="status">{t("progress.loading")}</p>;
	}
	return (
		<section className="settings-field" data-testid="marketing-email-settings" aria-label={setting.title}>
			<label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44 }}>
				<input type="checkbox" checked={setting.email} aria-describedby="marketing-email-description"
					disabled={state !== "ready"}
					onChange={() => {
						setMessage("");
						if (setting.email) setState("confirm");
						else void save(true);
					}}
				/>
				{setting.title}
			</label>
			<p id="marketing-email-description" className="settings-hint">{setting.description}</p>
			{setting.notice && <p className="settings-hint">{setting.notice}</p>}
			{state === "confirm" && (
				<div role="group" aria-label={setting.withdrawTitle}>
					<strong>{setting.withdrawTitle}</strong>
					<p>{setting.withdrawDescription}</p>
					<div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
						<button className="voice-preview-btn" type="button" onClick={() => setState("ready")}>{setting.cancel}</button>
						<button className="voice-preview-btn" type="button" onClick={() => void save(false)}>{setting.withdraw}</button>
					</div>
				</div>
			)}
			<output aria-live="polite">{state === "saving" ? t("settings.saving") : message}</output>
		</section>
	);
}
