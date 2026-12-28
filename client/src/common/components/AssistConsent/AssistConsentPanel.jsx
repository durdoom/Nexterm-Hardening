
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@mdi/react";
import { mdiHandHeartOutline, mdiCheck, mdiClose, mdiEyeOutline } from "@mdi/js";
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
// Also lists ACTIVE assistance grants (GET /api/assist/active) with a Revoke
// action; revoking closes the requester's viewer via the server-side socket
// teardown. All authorization is enforced server-side; the UI only submits decisions.
const AssistConsentPanel = () => {
    const { t } = useTranslation();
    const { activeSessions } = useActiveSessions() || {};
    const [pending, setPending] = useState([]);
    const [active, setActive] = useState([]);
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
        try {
            const list = await getRequest("assist/active");
            setActive(Array.isArray(list) ? list : []);
        } catch {
            // polling failure is non-fatal; the next tick retries
        }
    }, []);

    useEffect(() => {
        refresh();
        const timer = setInterval(refresh, POLL_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [refresh]);

    // D-1: a session counts as live only if it is not hibernated AND its master
    // connection is established. "!isHibernated" alone also matched dead join
    // tabs, causing Approve to bind a non-existent sessionId (server then
    // rejects with 403). Ownership is guaranteed by the /sessions API itself
    // (it only lists the account's own sessions) and re-verified server-side
    // at decision time.
    const liveSessionsFor = useMemo(() => (entryId) =>
        (activeSessions || []).filter((s) =>
            !s.isHibernated && s.established === true && !s.automated
            && String(s.server?.id) === String(entryId)),
    [activeSessions]);

    // D-1: auto-select only when there is exactly one suitable live session —
    // never bind a first-match blindly. Stale choices are dropped when the
    // underlying session is no longer live.
    useEffect(() => {
        setSessionChoices((prev) => {
            const next = {};
            for (const p of pending) {
                const choices = liveSessionsFor(p.entryId);
                const prevChoice = prev[p.assistId];
                const stillLive = prevChoice && choices.some((c) => c.id === prevChoice.id);
                if (stillLive) next[p.assistId] = prevChoice;
                else if (choices.length === 1) next[p.assistId] = choices[0];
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
                // SelectBox passes the option VALUE (session id string); accept
                // both the raw id and a legacy {id} object.
                const chosenRaw = sessionChoices[assistId];
                const chosen = typeof chosenRaw === "string" ? { id: chosenRaw } : chosenRaw;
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

    const revoke = async (assistId) => {
        setBusy(assistId);
        setError(null);
        try {
            await postRequest(`assist/${assistId}/revoke`);
            await refresh();
        } catch (e) {
            setError(e?.message || t("assist.consent.errorRevoke"));
        } finally {
            setBusy(null);
        }
    };

    if (!pending.length && !active.length) return null;

    return (
        <div className="assist-consent-panel" role="region" aria-label={t("assist.consent.title")}>
            <div className="assist-consent-header">
                <Icon path={mdiHandHeartOutline} className="consent-icon" />
                <span>{t("assist.consent.title")}</span>
            </div>
            {error && <div className="assist-consent-error" role="alert">{error}</div>}
            {pending.map((p) => {
                const choices = liveSessionsFor(p.entryId);
                window.__assistDbg = window.__assistDbg || []; window.__assistDbg.push([p.assistId, JSON.stringify(choices.map(c=>({id:c.id,est:c.established,hib:c.isHibernated,aut:c.automated,srv:c.server&&c.server.id})))]);
                const chosenRaw = sessionChoices[p.assistId];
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
                                    selected={chosenRaw?.id ?? chosenRaw ?? null}
                                    setSelected={(opt) => setSessionChoices((prev) => ({ ...prev, [p.assistId]: opt }))}
                                    id={`assist-session-${p.assistId}`}
                                />
                            ) : (
                                <span className="assist-no-session">{t("assist.consent.noLiveSession")}</span>
                            )}
                            <Button text={t("assist.consent.approve")} icon={mdiCheck}
                                    onClick={() => decide(p.assistId, "grant")}
                                    disabled={busy === p.assistId || !(typeof chosenRaw === "string" ? chosenRaw : chosenRaw?.id)} />
                            <Button type="secondary" text={t("assist.consent.deny")} icon={mdiClose}
                                    onClick={() => decide(p.assistId, "deny")}
                                    disabled={busy === p.assistId} />
                        </div>
                    </div>
                );
            })}
            {active.map((a) => (
                <div className="assist-consent-card assist-active-card" key={a.assistId}>
                    <div className="assist-request-meta">
                        <span className="assist-active-badge">
                            <Icon path={mdiEyeOutline} size={0.7} />
                            {t("assist.consent.activeStatus")}
                        </span>
                        <span className="assist-requester">{t("assist.consent.requester", { id: a.requesterId })}</span>
                        <span className="assist-entry">{t("assist.consent.entry", { entry: `#${a.entryId}` })}</span>
                        {a.startedAt && <span className="assist-expiry">{t("assist.consent.startedAt", { time: new Date(a.startedAt).toLocaleTimeString() })}</span>}
                    </div>
                    <div className="assist-consent-actions">
                        <Button type="secondary" text={t("assist.consent.revoke")} icon={mdiClose}
                                onClick={() => revoke(a.assistId)}
                                disabled={busy === a.assistId} />
                    </div>
                </div>
            ))}
        </div>
    );
};

export default AssistConsentPanel;
