"use strict";

const LabAuth = (() => {
    const client = window.agrmSupabase;
    const logins = { faculty: "admin.html", scholar: "scholar-login.html" };
    const dashboards = { faculty: "facultyportal.html", scholar: "studentportal.html" };
    const missingSession = (error) => error?.name === "AuthSessionMissingError" ||
        [400, 401, 403].includes(Number(error?.status));

    function emailFor(username) {
        const email = username.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw new Error("Enter your full registered email in the Username field.");
        }
        return email;
    }

    async function user() {
        const response = await client.auth.getUser();
        if (response.error) {
            if (missingSession(response.error)) return null;
            throw response.error;
        }
        return response.data?.user ?? null;
    }

    async function identities() {
        const response = await client.rpc("agrm_portal_identity");
        if (response.error) throw response.error;
        return response.data ?? [];
    }

    function destination(role, records) {
        if (records.some((identity) => identity.portal_role === role)) return dashboards[role];
        return null;
    }

    function authURL(file) {
        return new URL(file, window.location.href);
    }

    function loginURL(role, message = "") {
        const url = authURL(logins[role]);
        if (message) url.searchParams.set("notice", message);
        return url;
    }

    function recoveryURL(role) {
        const url = authURL("reset-password.html");
        if (role === "scholar") url.searchParams.set("login", "scholar");
        return url;
    }

    function recoveryClient() {
        return window.createAgrmRecoveryClient();
    }

    return { client, emailFor, user, identities, destination, loginURL, recoveryURL, recoveryClient };
})();
