import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { createScholarHandler, type Dependencies } from "./handler.ts";

const requestMarker = "agrm_provisioning_request";
const codeConstraint = '"agrm_scholars_scholar_code_key"';

function requiredEnv(name: string): string {
    const value = Deno.env.get(name);
    if (!value) throw new Error("Missing Edge Function setting: " + name);
    return value;
}

function configuredOrigins(): ReadonlySet<string> {
    const origins = requiredEnv("SCHOLAR_PROVISION_ORIGINS").split(",").map((value) => value.trim());
    for (const value of origins) {
        const parsed = new URL(value);
        const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
        if (parsed.origin !== value || !(parsed.protocol === "https:" || (local && parsed.protocol === "http:"))) {
            throw new Error("Set SCHOLAR_PROVISION_ORIGINS to exact HTTPS or localhost origins.");
        }
    }
    return new Set(origins);
}

function buildDependencies(): Dependencies {
    const projectUrl = requiredEnv("SUPABASE_URL");
    const anonKey = requiredEnv("SUPABASE_ANON_KEY");
    const serviceKey = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
    const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
    const authFetch: typeof fetch = (url, init) => fetch(url, {
        ...init, redirect: "error", signal: AbortSignal.timeout(12000)
    });
    const privileged = createClient(projectUrl, serviceKey, { ...options, global: { fetch: authFetch } });
    const callerFor = (token: string) => createClient(projectUrl, anonKey, {
        ...options, global: { fetch: authFetch, headers: { Authorization: "Bearer " + token } }
    });
    return {
        async authorize(token) {
            const caller = callerFor(token);
            const { data: auth, error: authError } = await caller.auth.getUser(token);
            if (authError) {
                if ([400, 401, 403].includes(Number(authError.status))) return { status: "invalid" };
                throw new Error("Auth verification failed.");
            }
            const user = auth.user;
            if (!user || user.is_anonymous) return { status: "invalid" };
            const { data: identities, error } = await caller.rpc("agrm_portal_identity");
            if (error) throw new Error("Identity lookup failed.");
            // Both active administrators and active faculty have this backend identity.
            const allowed = Array.isArray(identities) && identities.some((identity) =>
                identity.portal_role === "faculty" && identity.profile_id === user.id
            );
            return allowed ? { status: "allowed" } : { status: "denied" };
        },

        async createAuth(input, operationId) {
            const { data, error } = await privileged.auth.admin.createUser({
                email: input.email,
                password: input.password,
                email_confirm: true,
                app_metadata: { [requestMarker]: operationId }
            });
            if (error) {
                if (error.code === "email_exists" || error.code === "user_already_exists") return { status: "duplicate" };
                if (["weak_password", "validation_failed", "email_address_invalid", "email_provider_disabled"]
                    .includes(error.code ?? "")) return { status: "rejected" };
                return { status: "unknown" };
            }
            const user = data.user;
            if (user?.id && user.email === input.email && user.app_metadata[requestMarker] === operationId) {
                return { status: "created", userId: user.id };
            }
            return { status: "unknown" };
        },

        async insertProfile(userId, name, code, token) {
            // RLS checks the caller again at insert time. The active column defaults to true.
            const { error } = await callerFor(token).from("agrm_scholars").insert({
                auth_user_id: userId, display_name: name, scholar_code: code
            });
            if (!error) return "created";
            if (error.code === "23505") return error.message.includes(codeConstraint) ? "duplicate_code" : "unknown";
            // A definitive database rejection can be compensated. Transport failures can hide commits.
            if (["23502", "23503", "23514", "22001", "42501", "42P01"].includes(error.code)) return "rejected";
            return "unknown";
        },

        async rollback(userId, email, operationId) {
            // Match only the Auth account created by this invocation with server-controlled metadata.
            const { data, error } = await privileged.auth.admin.getUserById(userId);
            if (error || data.user?.id !== userId || data.user.email !== email ||
                data.user.app_metadata[requestMarker] !== operationId) return false;

            const mapping = await privileged.from("agrm_scholars").select("id")
                .eq("auth_user_id", userId).maybeSingle();
            if (mapping.error || mapping.data) return false;
            const staff = await privileged.from("admin_profiles").select("user_id")
                .eq("user_id", userId).maybeSingle();
            if (staff.error || staff.data) return false;

            const deletion = await privileged.auth.admin.deleteUser(userId);
            return !deletion.error;
        },

        report(operationId, reason) {
            console.warn("Scholar provisioning", { operationId, reason });
        }
    };
}

Deno.serve(createScholarHandler(buildDependencies(), configuredOrigins()));
