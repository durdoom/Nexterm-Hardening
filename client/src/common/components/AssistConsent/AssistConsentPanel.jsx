
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@mdi/react";
import { mdiHandHeartOutline, mdiCheck, mdiClose } from "@mdi/js";
import { getRequest, postRequest } from "@/common/utils/RequestUtil.js";
import { useActiveSessions } from "@/common/contexts/SessionContext.jsx";
import Button from "@/common/components/Button";
import SelectBox from "@/common/components/SelectBox";
import "./styles.sass";

const POLL_INTERVAL_MS = 5000;

// Owner-side consent panel (Phase 8 / Remote Assist Consent UI).
// Polls GET /api/assist/pending for requests addressed to this account,
// binds the grant to one of the owner's live server sessions on the assisted
// entry (sessionId is required by the server), and supports deny/revoke.
// All authorization is enforced server-side; the UI only submits decisions.
const AssistConsentPanel = () => {
    const { t } = useTranslation();
    const { activeSessions } = useActiveSessions() || {};
    const [pending, setPending] = useState([]);
    const [sessionChoices, setSessionChoices] = useState({});
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);

    const refresh = useCallback(async () => {
        try {
            const list = await getRequest("assist/pending");
            setPending(Array.isArray(list) ? list : []);
        } catch {
            // polling failure is non-fatal; the next tick retries
        }
    }, []);

    useEffect(() => {
        refresh();
        const timer = setInterval(refresh, POLL_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [refresh]);

    const liveSessionsFor = useMemo(() => (entryId) =>
        (activeSessions || []).filter((s) => !s.isHibernated && String(s.server?.id) === String(entryId)),
    [activeSessions]);

    useEffect(() => {
        setSessionChoices((prev) => {
            const next = { ...prev };
            for (const p of pending) {
                const match = liveSessionsFor(p.entryId)[0];
                if (match) next[p.assistId] = match;
            }
            return next;
        });
    }, [pending, liveSessionsFor]);

    const decide = async (assistId, decision) => {
        setBusy(assistId);
        setError(null);
        try {
            const body = { decision };
            if (decision === "grant") {
                const chosen = sessionChoices[assistId];
                if (!chosen?.id) {
                    setError(t("assist.consent.errorNoSession"));
                    setBusy(null);
                    return;
                }
                body.sessionId = chosen.id;
            }
            await postRequest(`assist/${assistId}/decision`, body);
            await refresh();
        } catch (e) {
            setError(e?.message || t("assist.consent.errorDecision"));
        } finally {
            setBusy(null);
        }
    };

    if (!pending.length) return null;

    return (
        <div className="assist-consent-panel" role="region" aria-label={t("assist.consent.title")}>
            <div className="assist-consent-header">
                <Icon path={mdiHandHeartOutline} className="consent-icon" />
                <span>{t("assist.consent.title")}</span>
            </div>
            {error && <div className="assist-consent-error" role="alert">{error}</div>}
            {pending.map((p) => {
                const choices = liveSessionsFor(p.entryId);
                const chosen = sessionChoices[p.assistId];
                return (
                    <div className="assist-consent-card" key={p.assistId}>
                        <div className="assist-request-meta">
                            <span className="assist-requester">{t("assist.consent.requester", { id: p.requesterId })}</span>
                            <span className="assist-entry">{t("assist.consent.entry", { entry: `#${p.entryId}` })}</span>
                            {p.consentExpiresAt && <span className="assist-expiry">{t("assist.consent.expiresAt", { time: new Date(p.consentExpiresAt).toLocaleTimeString() })}</span>}
                            {p.reason && <span className="assist-reason">{p.reason}</span>}
                        </div>
                        <div className="assist-consent-actions">
                            {choices.length > 0 ? (
                                <SelectBox
                                    options={choices.map((s) => ({
                                        value: s.id,
                                        label: t("assist.consent.sessionOption", { id: s.id, type: s.type || "session" }),
                                    }))}
                                    selected={chosen?.id ?? null}
                                    setSelected={(opt) => setSessionChoices((prev) => ({ ...prev, [p.assistId]: opt }))}
                                    id={`assist-session-${p.assistId}`}
                                />
                            ) : (
                                <span className="assist-no-session">{t("assist.consent.noLiveSession")}</span>
                            )}
                            <Button text={t("assist.consent.approve")} icon={mdiCheck}
                                    onClick={() => decide(p.assistId, "grant")}
                                    disabled={busy === p.assistId || !chosen?.id} />
                            <Button type="secondary" text={t("assist.consent.deny")} icon={mdiClose}
                                    onClick={() => decide(p.assistId, "deny")}
                                    disabled={busy === p.assistId} />
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

export default AssistConsentPanel;
