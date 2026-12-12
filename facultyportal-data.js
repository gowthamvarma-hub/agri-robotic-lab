"use strict";

const Portal = (() => {
    const get = (id) => document.getElementById(id);
    const client = window.agrmSupabase;
    const buckets = { submission: "agrm-assignment-submissions", material: "agrm-shared-materials" };
    const mime = {
        pdf: "application/pdf",
        doc: "application/msword",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ppt: "application/vnd.ms-powerpoint",
        pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    };
    const ist = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
    });
    const displayDate = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
    const titles = { available: "Available", reserved: "Reserved", issued: "Issued", unavailable: "Unavailable" };
    const conditionLabel = (condition) => condition === "good" ? "Good" : "Under repair";

    function dateKey(value = new Date()) {
        const parts = Object.fromEntries(ist.formatToParts(value).map(({ type, value }) => [type, value]));
        return parts.year + "-" + parts.month + "-" + parts.day;
    }

    function isDate(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(value + "T00:00:00Z");
        return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
    }

    function formatDate(value) {
        if (!value) return "—";
        const key = isDate(value) ? value : dateKey(new Date(value));
        return displayDate.format(new Date(key + "T00:00:00Z"));
    }

    function validateDate(value, minimum, label) {
        if (!isDate(value)) throw new Error("Enter a valid " + label + ".");
        if (minimum && value < minimum) throw new Error("The " + label + " must be today or later (IST).");
        return value;
    }

    function requiredText(value, label) {
        if (!value.trim()) throw new Error("Enter " + label + ".");
        return value.trim();
    }

    function matchesFilter(name, date, { term = "", from = "", to = "" } = {}) {
        return name.toLowerCase().includes(term.trim().toLowerCase()) &&
            (!from || date >= from) && (!to || date <= to);
    }

    function extension(name) {
        return name.split(".").at(-1).toLowerCase();
    }

    function validateFile(file) {
        if (!file || !Object.hasOwn(mime, extension(file.name)) || !file.name.includes(".")) {
            throw new Error("Choose a PDF, Word, or PowerPoint document.");
        }
        if (!file.size || file.size > 10 * 1024 * 1024) {
            throw new Error("The document must be non-empty and at most 10 MiB.");
        }
        return extension(file.name);
    }

    async function result(promise) {
        const { data, error } = await promise;
        if (error) {
            const problem = new Error(error.message || "The request could not be completed.");
            problem.code = error.code || error.error;
            problem.status = error.statusCode || error.status;
            throw problem;
        }
        return data;
    }

    const rpc = (name, args = {}) => result(client.rpc("agrm_" + name, args));
    const from = (table) => client.from("agrm_" + table);

    async function pages(query) {
        const rows = [];
        const size = 500;
        while (true) {
            const page = await result(query().range(rows.length, rows.length + size - 1));
            rows.push(...page);
            if (page.length < size) return rows;
        }
    }

    function rows(table, columns, order, filter = (query) => query) {
        return pages(() => order.reduce((query, key) => query.order(key), filter(from(table).select(columns))));
    }

    async function catalog() {
        const [equipment, availability] = await Promise.all([
            rows("equipment", "id,asset_code,name,item_type,description,condition,expected_available_on", ["name", "id"],
                (query) => query.is("archived_at", null)),
            pages(() => client.rpc("agrm_equipment_availability", {}, { get: true }).order("equipment_id"))
        ]);
        const byId = new Map(availability.map((entry) => [entry.equipment_id, entry]));
        return equipment.map((item) => ({
            ...item,
            availability: titles[byId.get(item.id)?.availability] || "Unavailable",
            availableDate: byId.get(item.id)?.expected_available_on || null
        }));
    }

    const materials = () => rows("shared_materials", "id,title,object_path,original_name,published_at", ["published_at", "id"]);

    // Retain the path in memory so retrying finalization can reuse the uploaded object.
    function stageFile(kind, prefix, file) {
        const ext = validateFile(file);
        const path = prefix + "/" + crypto.randomUUID() + "." + ext;
        // Multipart uploads use the Blob type, which browsers may omit for Office files.
        const content = file.slice(0, file.size, mime[ext]);
        let uploaded = false;
        return {
            path,
            async upload() {
                if (uploaded) return;
                try {
                    await result(client.storage.from(buckets[kind]).upload(path, content, {
                        contentType: mime[ext], cacheControl: "0", upsert: false
                    }));
                } catch (error) {
                    // A retry can encounter the object from an upload whose response was lost.
                    if (Number(error.status) !== 409 &&
                        !["Duplicate", "ResourceAlreadyExists", "KeyAlreadyExists"].includes(error.code)) throw error;
                }
                uploaded = true;
            }
        };
    }

    const fetchFile = (kind, path) => result(client.storage.from(buckets[kind]).download(path));

    function saveBlob(blob, name) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    function start(role, load, clear) {
        const layout = document.querySelector(".portal-layout");
        const live = get("portal-status");
        const access = get("portal-access");
        const message = get("portal-access-message");
        const refreshButton = get("portal-refresh");
        const logout = get("portal-logout");
        let ticket = 0;
        let pending = false;
        let queued = false;
        let userId = null;
        let signingOut = false;

        function lockView() {
            layout.hidden = true;
            access.hidden = false;
            refreshButton.hidden = true;
            live.textContent = "";
            clear();
        }

        async function refresh({ foreground = false } = {}) {
            if (signingOut) return;
            if (!client) {
                message.textContent = "The Supabase connection could not load. Reload the page and try again.";
                return;
            }
            if (pending) {
                if (foreground) queued = true;
                return;
            }
            pending = true;
            const generation = ticket;
            const current = () => generation === ticket;
            if (foreground && !layout.hidden) live.textContent = "Refreshing…";
            let authorized = false;
            try {
                const user = await LabAuth.user();
                if (!current()) return;
                if (!user) {
                    userId = null;
                    lockView();
                    logout.hidden = true;
                    location.replace(LabAuth.loginURL(role, "expired"));
                    return;
                }
                if (userId && user.id !== userId) lockView();
                userId = user.id;
                logout.hidden = false;
                const identities = await LabAuth.identities();
                if (!current()) return;
                const identity = identities.find((entry) => entry.portal_role === role);
                if (!identity) {
                    lockView();
                    message.textContent = "This signed-in account has no active " + role + " portal access. Contact the lab administrator.";
                    return;
                }
                authorized = true;
                await load(identity, current);
                if (!current()) return;
                layout.hidden = false;
                access.hidden = true;
                refreshButton.hidden = false;
                live.textContent = "";
            } catch (error) {
                if (!current()) return;
                if (!authorized || error.code === "42501" || Number(error.status) === 401 || Number(error.status) === 403) lockView();
                const text = "Could not refresh portal data. " + (error.message || "Try again.");
                if (layout.hidden) message.textContent = text;
                else live.textContent = text;
            } finally {
                pending = false;
                if (queued) {
                    queued = false;
                    void refresh();
                }
            }
        }

        if (client) {
            client.auth.onAuthStateChange((event, session) => {
                if (signingOut) return;
                if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") return;
                if (event === "SIGNED_IN" && session?.user?.id === userId) return;
                ticket += 1;
                userId = session?.user?.id ?? null;
                logout.hidden = true;
                lockView();
                message.textContent = "Checking portal access…";
                setTimeout(() => refresh({ foreground: true }), 0);
            });
        }

        logout.addEventListener("click", async () => {
            if (signingOut) return;
            signingOut = true;
            ticket += 1;
            logout.disabled = true;
            lockView();
            message.textContent = "Signing out…";
            try {
                const { error } = await client.auth.signOut({ scope: "local" });
                if (error) throw error;
                userId = null;
                logout.hidden = true;
                location.replace(LabAuth.loginURL(role, "signedout"));
            } catch {
                signingOut = false;
                logout.disabled = false;
                message.textContent = "Could not sign out. Try Log out again.";
            }
        });

        refreshButton.addEventListener("click", () => refresh({ foreground: true }));
        get("portal-retry").addEventListener("click", () => {
            message.textContent = "Checking portal access…";
            void refresh({ foreground: true });
        });
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) void refresh();
        });
        window.addEventListener("focus", () => refresh());
        window.addEventListener("pagehide", (event) => {
            if (!event.persisted) return;
            ticket += 1;
            logout.hidden = true;
            lockView();
        });
        window.addEventListener("pageshow", (event) => { if (event.persisted) void refresh({ foreground: true }); });
        setInterval(() => { if (!document.hidden) void refresh(); }, 30000);
        void refresh();
        return () => refresh({ foreground: true });
    }

    return { get, dateKey, isDate, formatDate, validateDate, requiredText, matchesFilter,
        conditionLabel, extension, validateFile, rpc, rows, from, result, catalog, materials, stageFile,
        fetchFile, saveBlob, start };
})();
