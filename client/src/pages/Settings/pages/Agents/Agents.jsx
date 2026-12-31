import "./styles.sass";
import { useEffect, useState, useCallback } from "react";
import { useTranslation, Trans } from "react-i18next";
import { getRequest, putRequest, deleteRequest, postRequest } from "@/common/utils/RequestUtil.js";
import Button from "@/common/components/Button";
import { DialogProvider } from "@/common/components/Dialog";
import { useToast } from "@/common/contexts/ToastContext.jsx";
import { ActionConfirmDialog } from "@/common/components/ActionConfirmDialog/ActionConfirmDialog.jsx";
import Input from "@/common/components/IconInput";
import Icon from "@mdi/react";
import {
    mdiPlus, mdiTrashCan, mdiCellphoneArrowDown, mdiFormTextbox, mdiContentCopy,
    mdiRefresh, mdiCircle, mdiClose, mdiCheck, mdiTagOutline, mdiLaptop,
    mdiClockOutline, mdiShieldOff,
} from "@mdi/js";
import { SettingsHeading } from "@/common/components/SettingsDialog/SettingsHeading.jsx";
import EmptyState from "@/common/components/EmptyState";

export const Agents = () => {
    const { t } = useTranslation();
    const [agents, setAgents] = useState(null);
    const [organizations, setOrganizations] = useState([]);
    const [organizationId, setOrganizationId] = useState(null);
    const [dialogOpen, setDialogOpen] = useState(false);
    const [agentName, setAgentName] = useState("");
    const [saving, setSaving] = useState(false);
    const [deleteConfirmDialog, setDeleteConfirmDialog] = useState({ open: false, agent: null });
    const [revokeConfirmDialog, setRevokeConfirmDialog] = useState({ open: false, agent: null });
    const [codeBanner, setCodeBanner] = useState(null);
    const [copied, setCopied] = useState(false);
    const { sendToast } = useToast();

    const loadOrganizations = useCallback(async () => {
        try {
            const orgs = await getRequest("organizations");
            setOrganizations(orgs);
            setOrganizationId(prev => prev ?? orgs?.[0]?.id ?? null);
        } catch (error) {
            setOrganizations([]);
        }
    }, []);

    const loadAgents = useCallback(async () => {
        if (!organizationId) return;
        try {
            const data = await getRequest(`agents?organizationId=${organizationId}`);
            setAgents(data);
        } catch (error) {
            setAgents(prev => prev ?? []);
            sendToast(t("common.errors.generalError"), error.message || t("settings.agents.errors.loadFailed"));
        }
    }, [sendToast, t, organizationId]);

    useEffect(() => {
        loadOrganizations();
    }, [loadOrganizations]);

    useEffect(() => {
        loadAgents();
        const interval = setInterval(loadAgents, 5000);
        return () => clearInterval(interval);
    }, [loadAgents]);

    const openCreateDialog = () => { setAgentName(""); setDialogOpen(true); };
    const closeDialog = () => { setDialogOpen(false); setAgentName(""); };

    const handleCreate = async () => {
        if (!agentName.trim()) return;
        setSaving(true);
        try {
            // AG-1 hardening (FINDING-3): tenant context via query; body = business fields only.
            const result = await putRequest(`agents?organizationId=${organizationId}`, { name: agentName.trim() });
            setCodeBanner({ name: result.name, code: result.enrollCode, expiresAt: result.codeExpiresAt });
            setCopied(false);
            closeDialog();
            loadAgents();
        } catch (error) {
            sendToast(t("common.error"), error.message || t("settings.agents.errors.createFailed"));
        } finally {
            setSaving(false);
        }
    };

    const handleDeleteRequest = (agent) => setDeleteConfirmDialog({ open: true, agent });
    const handleRevokeRequest = (agent) => setRevokeConfirmDialog({ open: true, agent });

    const handleDeleteConfirm = async () => {
        const agent = deleteConfirmDialog.agent;
        try {
            await deleteRequest(`agents/${agent.id}?organizationId=${agent.organizationId}`);
            sendToast(t("common.success"), t("settings.agents.messages.deleted"));
            loadAgents();
        } catch (error) {
            sendToast(t("common.error"), error.message || t("settings.agents.errors.deleteFailed"));
        }
        setDeleteConfirmDialog({ open: false, agent: null });
    };

    const handleRevokeConfirm = async () => {
        const agent = revokeConfirmDialog.agent;
        try {
            await postRequest(`agents/${agent.id}/revoke?organizationId=${agent.organizationId}`);
            sendToast(t("common.success"), t("settings.agents.messages.revoked"));
            loadAgents();
        } catch (error) {
            sendToast(t("common.error"), error.message || t("settings.agents.errors.revokeFailed"));
        }
        setRevokeConfirmDialog({ open: false, agent: null });
    };

    const handleRegenerateCode = async (agentId) => {
        try {
            const result = await postRequest(`agents/${agentId}/regenerate?organizationId=${organizationId}`);
            setCodeBanner({ name: result.name ?? agentId, code: result.enrollCode, expiresAt: result.codeExpiresAt });
            setCopied(false);
            loadAgents();
        } catch (error) {
            sendToast(t("common.error"), error.message || t("settings.agents.errors.regenerateFailed"));
        }
    };

    const copyCode = (code) => {
        navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const statusKey = (status) => ({
        pending: "settings.agents.status.pending",
        enrolled: "settings.agents.status.enrolled",
        revoked: "settings.agents.status.revoked",
    }[status] ?? "settings.agents.status.pending");

    return (
        <div className="agents-page">
            {codeBanner && (
                <div className="token-banner">
                    <Button className="close-btn" icon={mdiClose} onClick={() => setCodeBanner(null)} title={t("settings.agents.dismiss")} />
                    <p className="token-label"><Trans i18nKey="settings.agents.codeLabel" values={{ name: codeBanner.name }} components={{ strong: <strong /> }} /></p>
                    <p className="token-hint"><Trans i18nKey="settings.agents.codeHint" components={{ code1: <code /> }} /></p>
                    <div className="token-value">
                        <code>{codeBanner.code}</code>
                        <Button icon={copied ? mdiCheck : mdiContentCopy} onClick={() => copyCode(codeBanner.code)} title={t("settings.agents.copyCode")} />
                    </div>
                    {codeBanner.expiresAt && (
                        <p className="token-expiry">{t("settings.agents.codeExpires", { date: new Date(codeBanner.expiresAt).toLocaleString() })}</p>
                    )}
                </div>
            )}

            <div className="agents-section">
                <div className="section-header">
                    <div className="header-content">
                        <SettingsHeading>{t("settings.agents.title")}</SettingsHeading>
                        <p>{t("settings.agents.description")}</p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                        <select
                            value={organizationId ?? ""}
                            onChange={(e) => setOrganizationId(parseInt(e.target.value, 10))}
                            disabled={organizations.length === 0}
                            style={{ padding: "6px 10px", borderRadius: "6px" }}
                            aria-label={t("settings.agents.organization")}
                        >
                            {organizations.map((org) => (
                                <option key={org.id} value={org.id}>{org.name}</option>
                            ))}
                        </select>
                        <Button text={t("settings.agents.addAgent")} icon={mdiPlus} onClick={openCreateDialog} />
                    </div>
                </div>

                <div className="agents-grid">
                    {agents === null ? null : agents.length === 0 ? (
                        <EmptyState icon={mdiCellphoneArrowDown} title={t("settings.agents.noAgents")}
                                    description={t("settings.agents.noAgentsDescription")} />
                    ) : (
                        agents.map(agent => (
                            <div key={agent.id} className={`engine-card agent-card status-${agent.status}`}>
                                <div className="engine-info">
                                    <Icon path={mdiLaptop} className="engine-icon" />
                                    <div className="engine-details">
                                        <div className="engine-name-row">
                                            <h3>{agent.name}</h3>
                                            <span className={`engine-status status-${agent.status}`}>
                                                <Icon path={mdiCircle} className="status-dot" />
                                                {t(statusKey(agent.status))}
                                            </span>
                                            {agent.health && agent.status === "enrolled" && (
                                                <span className={`engine-status health-${agent.health}`}>
                                                    <Icon path={mdiCircle} className="status-dot" />
                                                    {t(`settings.agents.health.${agent.health}`)}{agent.health !== "online" && agent.lastSeenAgeSeconds != null ? ` · ${t("settings.agents.lastSeenAge", { seconds: agent.lastSeenAgeSeconds })}` : ""}
                                                </span>
                                            )}
                                        </div>
                                        <div className="engine-meta">
                                            {agent.hostname && (
                                                <span className="meta-item"><Icon path={mdiLaptop} />{agent.hostname}</span>
                                            )}
                                            {agent.os && (
                                                <span className="meta-item">
                                                    <Icon path={mdiTagOutline} />
                                                    {agent.os}{agent.agentVersion ? ` · v${agent.agentVersion}` : ""}
                                                </span>
                                            )}
                                            {agent.lastSeenAt && (
                                                <span className="meta-item">
                                                    <Icon path={mdiClockOutline} />
                                                    {t("settings.agents.lastSeen", { date: new Date(agent.lastSeenAt).toLocaleString() })}
                                                </span>
                                            )}
                                            {agent.status === "pending" && (
                                                <span className="meta-item"><Icon path={mdiClockOutline} />{t("settings.agents.awaitingEnroll")}</span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <div className="engine-actions">
                                    <Button type="primary" icon={mdiRefresh} onClick={() => handleRegenerateCode(agent.id)}
                                            title={t("settings.agents.regenerateCode")} />
                                    {agent.status === "enrolled" && (
                                        <Button type="secondary" icon={mdiShieldOff} onClick={() => handleRevokeRequest(agent)}
                                                title={t("settings.agents.revoke")} />
                                    )}
                                    <Button type="danger" icon={mdiTrashCan} onClick={() => handleDeleteRequest(agent)}
                                            title={t("settings.agents.deleteAgent")} />
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>

            <DialogProvider open={dialogOpen} onClose={closeDialog}>
                <div className="engine-dialog">
                    <h2>{t("settings.agents.dialog.title")}</h2>
                    <div className="form-group">
                        <label>{t("settings.agents.dialog.agentName")}</label>
                        <Input type="text" icon={mdiFormTextbox} value={agentName} setValue={setAgentName}
                               placeholder={t("settings.agents.dialog.namePlaceholder")} />
                    </div>
                    <div className="dialog-actions">
                        <Button text={t("common.actions.cancel")} onClick={closeDialog} type="secondary" />
                        <Button text={t("settings.agents.dialog.create")} onClick={handleCreate} type="primary"
                                disabled={saving || !agentName.trim()} />
                    </div>
                </div>
            </DialogProvider>

            <ActionConfirmDialog
                open={deleteConfirmDialog.open}
                setOpen={(open) => setDeleteConfirmDialog(prev => ({ ...prev, open }))}
                onConfirm={handleDeleteConfirm}
                text={t("settings.agents.deleteConfirm", { name: deleteConfirmDialog.agent?.name })}
            />

            <ActionConfirmDialog
                open={revokeConfirmDialog.open}
                setOpen={(open) => setRevokeConfirmDialog(prev => ({ ...prev, open }))}
                onConfirm={handleRevokeConfirm}
                text={t("settings.agents.revokeConfirm", { name: revokeConfirmDialog.agent?.name })}
            />
        </div>
    );
};
