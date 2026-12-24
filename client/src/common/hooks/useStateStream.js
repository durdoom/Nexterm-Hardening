import { useCallback, useEffect, useRef, useState } from "react";
import { useSocket } from "@/common/hooks/useSocket.js";
import { getTicketedWebSocketUrl, getTabId, getBrowserId } from "@/common/utils/ConnectionUtil.js";
import { closeAllPopouts } from "@/common/utils/PopoutUtil.js";

export const STATE_TYPES = { ENTRIES: "ENTRIES", IDENTITIES: "IDENTITIES", SNIPPETS: "SNIPPETS", CONNECTIONS: "CONNECTIONS", LIVE_SESSIONS: "LIVE_SESSIONS", SESSION_PRESENCE: "SESSION_PRESENCE", LOGOUT: "LOGOUT" };

export const forceLogoutClient = async () => {
    await closeAllPopouts();
    localStorage.removeItem("sessionToken");
    localStorage.removeItem("overrideToken");
    window.location.reload();
};

export const useStateStream = (sessionToken, handlers = {}) => {
    const handlersRef = useRef(handlers);
    const [connectionError, setConnectionError] = useState(false);
    const hasConnectedRef = useRef(false);
    const invalidatedRef = useRef(false);
    
    useEffect(() => { handlersRef.current = handlers; }, [handlers]);

    const [wsUrl, setWsUrl] = useState(null);

    const fetchTicketUrl = useCallback(() => {
        if (!sessionToken) { setWsUrl(null); return; }
        getTicketedWebSocketUrl("/api/ws/state", { sessionToken, tabId: getTabId(), browserId: getBrowserId() }).then((url) => setWsUrl(url));
    }, [sessionToken]);

    useEffect(() => { fetchTicketUrl(); return () => setWsUrl(null); }, [fetchTicketUrl]);
    
    const onOpen = useCallback(() => {
        hasConnectedRef.current = true;
        setConnectionError(false);
    }, []);
    
    const onClose = useCallback((e) => {
        if (e.code === 4003) {
            setWsUrl(null); // one-time ticket consumed/expired — re-ticket
            fetchTicketUrl();
        }
        if (e.code === 4010 && hasConnectedRef.current) {
            invalidatedRef.current = true;
            forceLogoutClient();
            return;
        }
        if (!hasConnectedRef.current) setConnectionError(true);
    }, []);
    
    const onError = useCallback(() => {
        if (!hasConnectedRef.current) setConnectionError(true);
    }, []);

    const onMessage = useCallback((event) => {
        try {
            const { type, data } = JSON.parse(event.data);
            if (type && handlersRef.current[type]) handlersRef.current[type](data);
        } catch {}
    }, []);

    const { sendMessage, readyState } = useSocket(wsUrl, {
        shouldReconnect: (e) => !invalidatedRef.current && e.code !== 4010 && ![4001, 4003, 4004].includes(e.code),
        reconnectAttempts: Infinity,
        reconnectInterval: 3000,
        onOpen,
        onClose,
        onError,
        onMessage,
    }, !!sessionToken);

    useEffect(() => {
        if (!sessionToken || hasConnectedRef.current || readyState !== WebSocket.CONNECTING) return;
        const timeout = setTimeout(() => { if (!hasConnectedRef.current) setConnectionError(true); }, 5000);
        return () => clearTimeout(timeout);
    }, [sessionToken, readyState]);

    useEffect(() => {
        if (!sessionToken) {
            hasConnectedRef.current = false;
            invalidatedRef.current = false;
            setConnectionError(false);
        }
    }, [sessionToken]);

    const requestRefresh = useCallback((type = null) => {
        if (readyState === WebSocket.OPEN) sendMessage(JSON.stringify({ action: "refresh", type }));
    }, [sendMessage, readyState]);

    return { isConnected: readyState === WebSocket.OPEN, connectionError, requestRefresh };
};
