"use strict";

(() => {
    const form = document.getElementById("resetPasswordForm");
    const message = document.getElementById("resetMessage");
    const password = document.getElementById("newPassword");
    const confirmation = document.getElementById("confirmPassword");
    const submit = form.querySelector('[type="submit"]');
    const back = document.getElementById("resetBack");
    const url = new URL(location.href);
    const role = url.searchParams.get("login") === "scholar" ? "scholar" : "faculty";
    const code = url.searchParams.get("code");
    const invalid = "This reset link is invalid or expired. Request a new link and open it in the same browser.";
    let recovery;
    let recoveryUser = null;

    back.href = LabAuth.loginURL(role).href;

    async function start() {
        try {
            if (!code || !LabAuth.client) {
                message.textContent = invalid;
                return;
            }
            recovery = LabAuth.recoveryClient();
            const { data, error } = await recovery.auth.exchangeCodeForSession(code);
            if (error || data?.redirectType !== "recovery" || !data.user?.id) {
                if (data?.session) await recovery.auth.signOut({ scope: "local" });
                message.textContent = invalid;
                return;
            }
            recoveryUser = data.user.id;
            form.hidden = false;
            message.textContent = "Choose and confirm your new password.";
            password.focus();
        } catch {
            message.textContent = invalid;
        } finally {
            // The SDK reads its flow parameters from the callback URL during exchange.
            history.replaceState(null, "", LabAuth.recoveryURL(role));
        }
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!recoveryUser || submit.disabled) return;
        if (password.value.length < 8) {
            message.textContent = "Use at least 8 characters.";
            return;
        }
        if (password.value !== confirmation.value) {
            message.textContent = "Passwords do not match.";
            return;
        }

        const secret = password.value;
        password.value = confirmation.value = "";
        submit.disabled = true;
        message.textContent = "Updating password…";
        try {
            const { data, error } = await recovery.auth.getUser();
            if (error || data?.user?.id !== recoveryUser) {
                recoveryUser = null;
                form.hidden = true;
                message.textContent = invalid;
                return;
            }
            const updated = await recovery.auth.updateUser({ password: secret });
            if (updated.error) {
                message.textContent = "Could not update the password. Try a stronger password or request a new link.";
                return;
            }
            recoveryUser = null;
            form.hidden = true;
            try {
                await recovery.auth.signOut({ scope: "local" });
            } finally {
                location.replace(LabAuth.loginURL(role, "reset"));
            }
        } catch {
            if (recoveryUser) message.textContent = "Could not update the password. Try again.";
        } finally {
            submit.disabled = false;
        }
    });

    void start();
})();
