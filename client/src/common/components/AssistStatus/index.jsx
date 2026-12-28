
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@mdi/react";
import { mdiClockOutline, mdiTimerSand, mdiRefresh, mdiEyeOutline } from "@mdi/js";
import { getRequest, postRequest } from "@/common/utils/RequestUtil.js";
import { getWebSocketUrl } from "@/common/utils/ConnectionUtil.js";
import { ServerContext } from "@/common/contexts/ServerContext.jsx";
import { UserContext } from "@/common/contexts/UserContext.jsx";
import { DialogProvider } from "@/common/components/Dialog";
import Button from "@/common/components/Button";
import SelectBox from "@/common/components/SelectBox";
import TextArea from "@/common/components/TextArea";
import { Terminal as Xterm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { createTerminalTheme } from "@/common/hooks/useTerminal.js";
import { usePreferences } from "@/common/contexts/PreferencesContext.jsx";
import "./styles.sass";

const POLL_MS = 4000;
const STATUS_KEY = { pending: "pending", active: "approved", denied: "denied", expired: "expired", ended: "ended", max_duration: "ended", idle_timeout: "ended" };
// Server close codes that carry a terminal assist outcome (see server/lib/remoteAssist.js).
const ASSIST_TERMINAL_CLOSE_CODES = new Set([4017]);

const AssistViewer = ({ wsUrl, entryName, onClosed }) => {
    const containerRef = useRef(null);
    const closedRef = useRef(false);
    const { t } = useTranslation();
    const { theme, getCurrentTheme, selectedFont, fontSize } = usePreferences();

    useEffect(() => {
        if (!containerRef.current) return;
        closedRef.current = false;
        const term = new Xterm({
            fontFamily: `${selectedFont}, monospace`, fontSize,
            theme: createTerminalTheme(theme, getCurrentTheme?.() ?? {}, "dark"),
            readOnly: true, disableStdin: true,
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(containerRef.current);
        fit.fit();

        const ws = new WebSocket(wsUrl);
        ws.binaryType = "arraybuffer";

        // Report a definitive close exactly once. A 4017 close is a terminal
        // assist outcome (revoked/expired by the server); other closes are
        // network problems - the server state is re-verified by the caller
        // before any UI verdict, so a transient network drop never shows as
        // "Ended". No automatic reconnect: the ws ticket is one-time, a new
        // one is only fetched while the server reports the assist as active.
        const reportClosed = (code) => {
            if (closedRef.current) return;
            closedRef.current = true;
            onClosed?.({ terminal: ASSIST_TERMINAL_CLOSE_CODES.has(code), code });
        };
        ws.onclose = (ev) => reportClosed(ev.code);
        ws.onerror = () => { /* the following close event carries the outcome */ };

        ws.onmessage = (ev) => {
            const data = ev.data instanceof ArrayBuffer ? new TextDecoder().decode(ev.data) : ev.data;
            term.write(data);
        };

        // Read-only viewer: never send resize/control messages into the
        // owner's PTY stream (the server would treat unknown text as input).
        const onResize = () => fit.fit();
        window.addEventListener("resize", onResize);

        return () => {
            closedRef.current = true;
            window.removeEventListener("resize", onResize);
            ws.onclose = null;
            ws.onerror = null;
            try { ws.close(); } catch { /* already closing */ }
            term.dispose();
        };
    }, [wsUrl]);

    return (
        <div className="assist-viewer">
            <div className="assist-viewer-header">
                <Icon path={mdiEyeOutline} size={0.8} />
                <span>{t("assist.viewer.title", { entry: entryName })}</span>
            </div>
            <div className="assist-viewer-terminal" ref={containerRef} />
        </div>
    );
};

// D-2: requester state persistence. Only the assist IDENTIFIER is stored (per user,
// keyed by account id from /accounts/me). No session tokens or WS tickets are ever
// stored; every restore is re-verified server-side via GET /assist/:id which checks
// the requester binding and the current status.
const assistStoreKey = (userId) => `nexterm.assistRequest.${userId ?? "anon"}`;
const loadStoredAssistId = (userId) => {
    try { return localStorage.getItem(assistStoreKey(userId)) || null; } catch { return null; }
};
const storeAssistId = (userId, assistId) => {
    try {
        if (assistId) localStorage.setItem(assistStoreKey(userId), assistId);
        else localStorage.removeItem(assistStoreKey(userId));
    } catch { /* storage unavailable - persistence is best-effort */ }
};
const TERMINAL_ASSIST_STATUSES = new Set(["denied", "expired", "ended", "max_duration", "idle_timeout"]);

const AssistDialog = ({ open, onClose, initialEntryId }) => {
    const { t } = useTranslation();
    const { servers, getServerById } = useContext(ServerContext);
    const { user } = useContext(UserContext);
    const [entryId, setEntryId] = useState(initialEntryId ?? null);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [assist, setAssist] = useState(null);
    const [viewer, setViewer] = useState(null);

    // Re-opening the dialog after a terminal outcome (Ended/Denied/Expired)
    // resets the finished request so a fresh one can be submitted; the final
    // badge was visible while the dialog stayed open.
    useEffect(() => {
        if (!open) return;
        setEntryId(initialEntryId ?? null);
        setError(null);
        setAssist((prev) => (prev && TERMINAL_ASSIST_STATUSES.has(prev.status) ? null : prev));
        setViewer(null);
    }, [open, initialEntryId]);

    // D-2: after reload/re-login, restore the last assist of THIS user. The server
    // re-checks requester binding and status; unknown/expired ids are cleared.
    useEffect(() => {
        if (!open || assist || viewer || !user?.id) return;
        let stop = false;
        const stored = loadStoredAssistId(user.id);
        if (!stored) return;
        (async () => {
            try {
                const res = await getRequest(`assist/${stored}`);
                if (stop) return;
                if (TERMINAL_ASSIST_STATUSES.has(res.status)) {
                    storeAssistId(user.id, null);
                    return;
                }
                setAssist((prev) => ({ ...prev, ...res }));
            } catch {
                // 404 / transient - the id is not recoverable for this user
                if (!stop) storeAssistId(user.id, null);
            }
        })();
        return () => { stop = true; };
    }, [open, user?.id, assist, viewer]);

    // D-2: keep the stored id in sync with the live assist lifecycle; terminal
    // statuses clear the local state.
    useEffect(() => {
        if (!user?.id) return;
        if (assist?.assistId && !TERMINAL_ASSIST_STATUSES.has(assist.status)) storeAssistId(user.id, assist.assistId);
        else if ((!assist?.assistId || TERMINAL_ASSIST_STATUSES.has(assist.status))) storeAssistId(user.id, null);
    }, [user?.id, assist?.assistId, assist?.status]);

    // poll assist status. Polling continues while the viewer is open so a
    // revoke/expiry is noticed even if the WS close event is missed.
    useEffect(() => {
        if (!assist?.assistId) return;
        let stop = false;
        const poll = async () => {
            try {
                const res = await getRequest(`assist/${assist.assistId}`);
                if (stop) return;
                setAssist((prev) => ({ ...prev, ...res }));
            } catch (err) {
                if (stop) return;
                // A definitive 404 means the request is gone for this user
                // (revoked-and-purged, or foreign): treat as terminal instead of
                // polling a phantom forever. Real network errors stay transient.
                if (err?.code === 404 || err?.message === "Not found") {
                    setAssist((prev) => (prev ? { ...prev, status: "ended" } : prev));
                    try { storeAssistId(user?.id, null); } catch { /* ignore */ }
                }
            }
        };
        poll();
        const iv = setInterval(poll, POLL_MS);
        return () => { stop = true; clearInterval(iv); };
    }, [assist?.assistId]);

    // terminal assist status: close the viewer, keep the final badge visible.
    useEffect(() => {
        if (assist && TERMINAL_ASSIST_STATUSES.has(assist.status) && viewer) setViewer(null);
    }, [assist?.status, viewer]);

    // on ACTIVE: fetch one-time ws-ticket and open read-only viewer.
    // Ticket claims are re-validated server-side at WS join (no sessionToken fallback).
    useEffect(() => {
        if (assist?.status !== "active" || viewer) return;
        let stop = false;
        (async () => {
            try {
                const res = await postRequest(`assist/${assist.assistId}/ws-ticket`);
                if (stop) return;
                const name = getServerById(assist.entryId)?.name;
                setViewer({ url: getWebSocketUrl(res.path, { ticket: res.ticket }), entryName: name });
            } catch (e) {
                if (!stop) setError(e?.message || t("assist.status.ticketError"));
            }
        })();
        return () => { stop = true; };
    }, [assist?.status, assist?.assistId, viewer]);

    // WS ended: distinguish a terminal assist outcome (server close 4017 or a
    // terminal status re-verified via GET) from a transient network drop. The
    // viewer is closed either way, but only a confirmed terminal status shows
    // the final badge and clears the stored request; on a network drop the
    // status dialog keeps polling and re-opens the viewer once the assist is
    // confirmed active again (server issues a fresh one-time ticket).
    const handleViewerClosed = async ({ terminal }) => {
        setViewer(null);
        if (!assist?.assistId) return;
        try {
            const res = await getRequest(`assist/${assist.assistId}`);
            if (TERMINAL_ASSIST_STATUSES.has(res.status)) {
                setAssist((prev) => ({ ...prev, ...res }));
                return;
            }
            if (!terminal) {
                // transient network drop: stay in the status dialog; the poll
                // and the active-effect above will re-open the viewer when the
                // connection is restored (server re-validates at join).
                setAssist((prev) => ({ ...prev, ...res }));
                return;
            }
            setAssist((prev) => ({ ...prev, ...res }));
        } catch {
            // state unreachable - keep whatever status we had; poll will retry
        }
    };

    const submit = async () => {
        setBusy(true); setError(null);
        try {
            const res = await postRequest("assist/request", { entryId, reason: reason.trim() || undefined });
            setAssist(res);
        } catch (e) {
            setError(e?.message || t("assist.request.error"));
        } finally { setBusy(false); }
    };

    if (!open) return null;
    const entryName = assist ? getServerById(assist.entryId)?.name : null;

    return (
        <DialogProvider open={open} onClose={onClose}>
            {viewer ? (
                <AssistViewer wsUrl={viewer.url} entryName={viewer.entryName} onClosed={handleViewerClosed} />
            ) : assist ? (
                <div className="assist-status">
                    <h2>{t("assist.status.title")}</h2>
                    {entryName && <p className="assist-entry-name">{entryName}</p>}
                    <div className={`assist-status-badge assist-status-${assist.status}`} role="status">
                        <Icon path={mdiClockOutline} size={0.8} />
                        <span>{t(`assist.status.${STATUS_KEY[assist.status] ?? assist.status}`)}</span>
                        {assist.status === "pending" && <Icon path={mdiTimerSand} className="assist-spin" size={0.8} />}
                    </div>
                    {error && <div className="assist-error" role="alert">{error}</div>}
                    <div className="dialog-actions">
                        <Button type="secondary" text={t("assist.status.close")} onClick={onClose} />
                    </div>
                </div>
            ) : (
                <div className="assist-request">
                    <h2>{t("assist.request.title")}</h2>
                    {error && <div className="assist-error" role="alert">{error}</div>}
                    <div className="form-group">
                        <label htmlFor="assist-entry">{t("assist.request.entry")}</label>
                        <SelectBox options={(servers || []).map((s) => ({ value: s.id, label: s.name }))}
                                   selected={entryId} setSelected={setEntryId} id="assist-entry" searchable />
                    </div>
                    <div className="form-group">
                        <label htmlFor="assist-reason">{t("assist.request.reason")}</label>
                        <TextArea value={reason} setValue={setReason} rows={3} maxLength={500} id="assist-reason"
                                  placeholder={t("assist.request.reasonPlaceholder")} />
                    </div>
                    <div className="dialog-actions">
                        <Button type="secondary" text={t("assist.request.cancel")} onClick={onClose} />
                        <Button text={t("assist.request.submit")} onClick={submit} disabled={busy || !entryId} />
                    </div>
                </div>
            )}
        </DialogProvider>
    );
};

export default AssistDialog;
