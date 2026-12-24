import { isTauri, getActiveServerUrl } from "@/common/utils/TauriUtil.js";

export const getBaseUrl = () => {
    if (isTauri()) {
        const serverUrl = getActiveServerUrl();
        if (serverUrl) return serverUrl;
    }
    return "";
};

export const getWebSocketBaseUrl = () => {
    if (isTauri()) {
        const serverUrl = getActiveServerUrl();
        if (serverUrl) {
            const url = new URL(serverUrl);
            return `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
        }
    }
    return "";
};

export const getWebSocketUrl = (path, params = {}) => {
    const baseUrl = getWebSocketBaseUrl();
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    
    const url = baseUrl 
        ? `${baseUrl}${path}`
        : `${protocol}://${window.location.host}${path}`;
    
    const queryString = new URLSearchParams(params).toString();
    return queryString ? `${url}?${queryString}` : url;
};

export const getTabId = () => {
    let id = sessionStorage.getItem("nexterm_tab_id");
    if (!id) sessionStorage.setItem("nexterm_tab_id", id = `tab_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`);
    return id;
};

export const getBrowserId = () => {
    let id = localStorage.getItem("nexterm_browser_id");
    if (!id) localStorage.setItem("nexterm_browser_id", id = `browser_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`);
    return id;
};

const CREDENTIALLESS_PROTOCOLS = ["telnet", "demo"];

export const isCredentiallessProtocol = (protocol) => CREDENTIALLESS_PROTOCOLS.includes(protocol);

export const requiresIdentity = (server) => {
    if (!server) return false;
    if (server.type?.startsWith("pve-")) return false;
    return !isCredentiallessProtocol(server.protocol);
};

export const canConnectWithoutPrompt = (server) =>
    !requiresIdentity(server) || server?.identities?.length > 0;

// H2 hardening: fetch a one-time ticket instead of putting the session token
// into the WebSocket query string.
export const fetchWsTicket = async (path, extraParams = {}) => {
    const baseUrl = getBaseUrl();
    const fullUrl = baseUrl ? `${baseUrl}/api/tickets` : "/api/tickets";

    let response;
    if (isTauri()) {
        const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
        response = await tauriFetch(fullUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${getToken()}` },
            body: JSON.stringify({ path, ...extraParams }),
        });
    } else {
        const { getToken } = await import("@/common/utils/RequestUtil.js");
        response = await fetch(fullUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${getToken()}` },
            body: JSON.stringify({ path, ...extraParams }),
        });
    }

    if (!response.ok) throw new Error(`Ticket request failed: ${response.status}`);
    const data = await response.json();
    return data.ticket;
};

export const fetchHttpTicket = async (path) => {
    const ticket = await fetchWsTicket(path, {});
    return ticket;
};

export const getTicketedWebSocketUrl = async (path, params = {}) => {
    const { sessionToken, entryId, sessionId, joinSessionId, ...rest } = params;
    if (params.shareId) return getWebSocketUrl(path, params); // shared links stay as-is

    const extra = {};
    if (entryId) extra.entryId = entryId;
    if (sessionId) extra.sessionId = sessionId;
    if (joinSessionId) extra.joinSessionId = joinSessionId;

    const ticket = await fetchWsTicket(path, extra);
    return getWebSocketUrl(path, { ticket, ...rest });
};
