import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Icon from "@mdi/react";
import { mdiClockOutline, mdiTimerSand, mdiRefresh, mdiEyeOutline } from "@mdi/js";
import { getRequest, postRequest } from "@/common/utils/RequestUtil.js";
import { getWebSocketUrl } from "@/common/utils/ConnectionUtil.js";
import { ServerContext } from "@/common/contexts/ServerContext.jsx";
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
const STATUS_KEY = { pending: "pending", active: "approved", denied: "denied", expired: "expired", ended: "ended" };

const AssistViewer = ({ wsUrl, entryName }) => {
    const containerRef = useRef(null);
    const { t } = useTranslation();
    const { theme, getCurrentTheme, selectedFont, fontSize } = usePreferences();

    useEffect(() => {
        if (!containerRef.current) return;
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
        ws.onmessage = (ev) => {
            const data = ev.data instanceof ArrayBuffer ? new TextDecoder().decode(ev.data) : ev.data;
            term.write(data);
        };
        const sendResize = () => { if (ws.readyState === 1) ws.send(`RESIZE:${term.cols}:${term.rows}:`); };
        ws.onopen = sendResize;
        const onResize = () => { fit.fit(); sendResize(); };
        window.addEventListener("resize", onResize);

        return () => {
            window.removeEventListener("resize", onResize);
            ws.close();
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

const AssistDialog = ({ open, onClose, initialEntryId }) => {
    const { t } = useTranslation();
    const { servers, getServerById } = useContext(ServerContext);
    const [entryId, setEntryId] = useState(initialEntryId ?? null);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [assist, setAssist] = useState(null);
    const [viewer, setViewer] = useState(null);

    useEffect(() => { if (open) { setEntryId(initialEntryId ?? null); setError(null); } }, [open, initialEntryId]);

    // poll assist status
    useEffect(() => {
        if (!assist?.assistId || viewer) return;
        let stop = false;
        const poll = async () => {
            try {
                const res = await getRequest(`assist/${assist.assistId}`);
                if (stop) return;
                setAssist((prev) => ({ ...prev, ...res }));
            } catch { /* transient */ }
        };
        const iv = setInterval(poll, POLL_MS);
        return () => { stop = true; clearInterval(iv); };
    }, [assist?.assistId, viewer]);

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
                <AssistViewer wsUrl={viewer.url} entryName={viewer.entryName} />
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
