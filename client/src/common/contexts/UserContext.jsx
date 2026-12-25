import { createContext, useEffect, useState } from "react";
import { lazyDialog } from "@/common/utils/lazyDialog.jsx";
import TranslationsReady from "@/common/components/TranslationsReady.jsx";
import { getRequest, postRequest } from "@/common/utils/RequestUtil.js";
import { useLocation, useNavigate } from "react-router-dom";
import { useToast } from "@/common/contexts/ToastContext.jsx";
import { isTauri, getActiveServerUrl, setActiveServerUrl } from "@/common/utils/TauriUtil.js";
import { markExplicitLogout } from "@/common/utils/OIDCLogoutUtil.js";
import {
    getServers, getActiveServerId,
    removeServer, updateServerToken, switchServer as switchServerUtil
} from "@/common/utils/ConnectorServers.js";

const LoginDialog = lazyDialog(() => import("@/common/components/LoginDialog"));
const ConnectorSetup = lazyDialog(() => import("@/common/components/ConnectorSetup"));

export const UserContext = createContext({});

export const UserProvider = ({ children }) => {
    const location = useLocation();
    const navigate = useNavigate();

    const isConnectorMode = isTauri();
    const hasActiveServer = !!getActiveServerUrl();

    const [sessionToken, setSessionToken] = useState(localStorage.getItem("overrideToken")
        || localStorage.getItem("sessionToken"));
    const [firstTimeSetup, setFirstTimeSetup] = useState(false);
    const [user, setUser] = useState(null);
    const [addingServer, setAddingServer] = useState(false);
    const {sendToast} = useToast();

    const updateSessionToken = (sessionToken) => {
        setSessionToken(sessionToken);
        localStorage.setItem("sessionToken", sessionToken);

        const activeId = getActiveServerId();
        if (activeId) updateServerToken(activeId, sessionToken);

        login();
    };

    const checkFirstTimeSetup = async () => {
        if (isConnectorMode && !hasActiveServer) return;

        try {
            const response = await getRequest("service/is-fts");
            setFirstTimeSetup(response);
        } catch (error) {
            console.error(error);
        }
    };

    const login = async () => {
        if (isConnectorMode && !hasActiveServer) return;
        
        try {
            const userObj = await getRequest("accounts/me");
            setUser(userObj);
        } catch (error) {
            if (error.message === "Unauthorized") {
                setSessionToken(null);
                localStorage.removeItem("sessionToken");
                checkFirstTimeSetup();
            } else {
                // N7: network/parse errors must not clobber the active session
                console.error("Session check failed, keeping current session:", error);
            }
        }
    };

    const logout = async () => {
        let result = null;
        if (!isConnectorMode) markExplicitLogout();

        try {
            result = await postRequest("auth/logout", { token: sessionToken });
        } catch {}

        if (isConnectorMode) {
            const activeId = getActiveServerId();
            if (activeId) removeServer(activeId);

            const remaining = getServers();
            if (remaining.length > 0) {
                switchServerUtil(remaining[0].id);
                return;
            }

            setActiveServerUrl(null);
            localStorage.removeItem("nexterm_active_server");
        }

        localStorage.removeItem("sessionToken");
        localStorage.removeItem("overrideToken");

        if (!isConnectorMode && result?.logoutUrl) {
            window.location.href = result.logoutUrl;
            return;
        }

        window.location.reload();
    };

    const overrideToken = (token) => {
        localStorage.setItem("overrideToken", token);
        setSessionToken(token);
        login();
    };

    const hasPermission = (permission) =>
        !!user && (user.isAdmin || (user.permissions || []).includes(permission));

    useEffect(() => {
        const searchParams = new URLSearchParams(location.search);
        const codeFromUrl = searchParams.get('code');
        const error = searchParams.get('error');
        
        if (codeFromUrl) {
            fetch('/api/auth/oidc/exchange', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: codeFromUrl }),
            })
                .then((r) => (r.ok ? r.json() : Promise.reject(new Error('code exchange failed'))))
                .then((data) => {
                    if (!data.token) throw new Error('code exchange failed');
                    updateSessionToken(data.token);
                    navigate('/servers', { replace: true });
                })
                .catch((e) => sendToast("Error", e.message));
        } else if (error) {
            sendToast("Error", error);
        }
    }, [location]);

    useEffect(() => {
        if (!user?.demoExpiresAt) return;
        const timer = setTimeout(logout, Math.max(0, new Date(user.demoExpiresAt).getTime() - Date.now()));
        return () => clearTimeout(timer);
    }, [user?.demoExpiresAt]);

    useEffect(() => {
        if (isConnectorMode && !hasActiveServer) return;

        sessionToken ? login() : checkFirstTimeSetup();
    }, [sessionToken]);

    return (
        <UserContext.Provider value={{ updateSessionToken, user, sessionToken, firstTimeSetup, login, logout, overrideToken, hasPermission, isConnectorMode, addingServer, setAddingServer }}>
            <TranslationsReady>
                {isConnectorMode ? (
                    <ConnectorSetup open={!sessionToken || addingServer} isAddMode={addingServer} onCancelAdd={() => setAddingServer(false)} />
                ) : (
                    <LoginDialog open={!sessionToken} />
                )}
            </TranslationsReady>
            {children}
        </UserContext.Provider>
    );
};