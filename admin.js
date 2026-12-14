"use strict";

(() => {
    const role = document.body.dataset.loginRole;
    const form = document.getElementById("loginForm");
    const username = document.getElementById("username");
    const password = document.getElementById("password");
    const message = document.getElementById("loginMessage");
    const forgot = document.getElementById("forgotPasswordButton");
    const login = form.querySelector('[type="submit"]');
    const switchAccount = document.getElementById("switchAccountButton");
    const toggle = document.getElementById("togglePassword");
    const client = LabAuth.client;
    let busy = false;

    const notices = {
        signedout: "You have signed out.",
        expired: "Sign in to continue.",
        reset: "Password updated. Sign in with your new password."
    };

    const notice = new URLSearchParams(location.search).get("notice");
    if (Object.hasOwn(notices, notice)) message.textContent = notices[notice];

    if (!client) {
        message.textContent = "Sign-in could not load. Reload this page and try again.";
        return;
    }

    function setBusy(value) {
        busy = value;
        login.disabled = forgot.disabled = switchAccount.disabled = value;
    }

    async function route(user) {
        if (!user) return false;
        const records = await LabAuth.identities();
        const page = LabAuth.destination(role, records);
        if (page) {
            location.replace(page);
            return true;
        }
        switchAccount.hidden = false;
        message.textContent = "This account has no active access to this portal. Contact the lab administrator or switch accounts.";
        return false;
    }

    async function restore() {
        if (busy) return;
        setBusy(true);
        try {
            await route(await LabAuth.user());
        } catch {
            message.textContent = "Could not verify your session. Try signing in again.";
        } finally {
            setBusy(false);
        }
    }

    function resolveEmail() {
        try {
            return LabAuth.emailFor(username.value);
        } catch (error) {
            message.textContent = error.message;
            username.focus();
            return null;
        }
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        const email = resolveEmail();
        if (!email) return;
        const secret = password.value;
        if (!secret) return;
        password.value = "";
        setBusy(true);
        message.textContent = "Signing in…";
        try {
            const response = await client.auth.signInWithPassword({ email, password: secret });
            if (response.error || !response.data?.user) {
                message.textContent = "Sign-in failed. Check your credentials or contact the lab administrator.";
                return;
            }
            await route(response.data.user);
        } catch {
            message.textContent = "Could not complete sign-in. Try again.";
        } finally {
            setBusy(false);
        }
    });

    let recovery;
    forgot.addEventListener("click", async () => {
        if (busy) return;
        const email = resolveEmail();
        if (!email) return;
        setBusy(true);
        message.textContent = "Requesting a password reset…";
        try {
            recovery ??= LabAuth.recoveryClient();
            await recovery.auth.resetPasswordForEmail(email, { redirectTo: LabAuth.recoveryURL(role).href });
        } catch {
            // Use the same response for valid and unknown accounts.
        } finally {
            message.textContent = "If this address can receive a reset link, check your inbox and open it in this browser.";
            setBusy(false);
        }
    });

    switchAccount.addEventListener("click", async () => {
        if (busy) return;
        setBusy(true);
        try {
            const { error } = await client.auth.signOut({ scope: "local" });
            if (error) throw error;
            switchAccount.hidden = true;
            message.textContent = "You have signed out. Sign in with another account.";
        } catch {
            message.textContent = "Could not sign out. Try again.";
        } finally {
            setBusy(false);
        }
    });

    toggle?.addEventListener("click", () => {
        const visible = password.type === "password";
        password.type = visible ? "text" : "password";
        toggle.textContent = visible ? "Hide password" : "Show password";
        toggle.setAttribute("aria-pressed", String(visible));
    });

    window.addEventListener("pageshow", (event) => { if (event.persisted) void restore(); });
    if (notice !== "reset") void restore();
})();
