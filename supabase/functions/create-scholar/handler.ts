export interface ScholarInput {
    name: string;
    scholarCode: string;
    email: string;
    password: string;
}

export type AuthCreation = { status: "created"; userId: string } |
    { status: "duplicate" | "rejected" | "unknown" };

export interface Dependencies {
    authorize(token: string): Promise<{ status: "allowed" | "invalid" | "denied" }>;
    createAuth(input: ScholarInput, operationId: string): Promise<AuthCreation>;
    insertProfile(userId: string, name: string, code: string, token: string): Promise<"created" | "duplicate_code" | "rejected" | "unknown">;
    rollback(userId: string, email: string, operationId: string): Promise<boolean>;
    report(operationId: string, reason: string): void;
}

const maxBody = 4096;

async function readInput(request: Request): Promise<ScholarInput | string> {
    const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (type !== "application/json" || !request.body) return "Send an account form as JSON.";
    if (Number(request.headers.get("content-length")) > maxBody) return "The request is too large.";

    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let content = "";
    let size = 0;
    let payload: unknown;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBody) {
                void reader.cancel().catch(() => {});
                return "The request is too large.";
            }
            content += decoder.decode(value, { stream: true });
        }
        payload = JSON.parse(content + decoder.decode());
    } catch {
        return "The account form could not be read.";
    } finally {
        reader.releaseLock();
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return "Enter a scholar name, scholar ID, email address, and temporary password.";
    }
    const { name, scholarCode, email, password } = payload as Record<string, unknown>;
    if (Object.keys(payload).length !== 4 || typeof name !== "string" || typeof scholarCode !== "string" ||
        typeof email !== "string" || typeof password !== "string") {
        return "Enter a scholar name, scholar ID, email address, and temporary password.";
    }
    const displayName = name.trim();
    const code = scholarCode.trim();
    const address = email.trim().toLowerCase();
    if (!displayName || displayName.length > 120 || /\p{Cc}/u.test(displayName)) {
        return "Enter a scholar name from 1 to 120 characters.";
    }
    if (!code || code.length > 64 || /\p{Cc}/u.test(code)) {
        return "Enter a scholar ID from 1 to 64 characters without control characters.";
    }
    if (address.length > 254 || !/^[^\s@<>,;:"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address)) {
        return "Enter a valid email address.";
    }
    if (!password.trim() || Array.from(password).length < 12 || new TextEncoder().encode(password).length > 72 || /\p{Cc}/u.test(password)) {
        return "Use at least 12 characters and at most 72 UTF-8 bytes, without control characters.";
    }
    return { name: displayName, scholarCode: code, email: address, password };
}

export function createScholarHandler(deps: Dependencies, origins: ReadonlySet<string>) {
    return async function handle(request: Request): Promise<Response> {
        const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
        const origin = request.headers.get("origin");
        const json = (status: number, body: object) => Response.json(body, { status, headers });

        if (origin && !origins.has(origin)) return json(403, { message: "This origin is not allowed." });
        if (origin) {
            headers.set("Access-Control-Allow-Origin", origin);
            headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
            headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info, x-region");
        }
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
        if (request.method !== "POST") {
            headers.set("Allow", "POST, OPTIONS");
            return json(405, { message: "Use POST to create a scholar account." });
        }

        const token = /^Bearer ([^\s]{1,8192})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
        if (!token) return json(401, { message: "Sign in as faculty to continue." });

        const operationId = crypto.randomUUID();
        let writeStarted = false;
        const review = (reason: string) => {
            deps.report(operationId, reason);
            return json(503, {
                message: "Account creation could not be confirmed. Ask the lab administrator to check before retrying.",
                reference: operationId
            });
        };

        try {
            const actor = await deps.authorize(token);
            if (actor.status === "invalid") return json(401, { message: "Sign in again to continue." });
            if (actor.status !== "allowed") return json(403, { message: "Active faculty access is required." });

            const input = await readInput(request);
            if (typeof input === "string") return json(400, { message: input });

            writeStarted = true;
            const auth = await deps.createAuth(input, operationId);
            if (auth.status === "duplicate" || auth.status === "rejected") {
                return auth.status === "duplicate"
                    ? json(409, { message: "An account already uses this email. Use another address or contact the lab administrator." })
                    : json(422, { message: "Supabase Auth rejected the account details. Check the email and password policy." });
            }
            if (auth.status !== "created") return review("auth_create_uncertain");

            const outcome = await deps.insertProfile(auth.userId, input.name, input.scholarCode, token);
            if (outcome === "created") {
                return json(201, { status: "created", scholarCode: input.scholarCode });
            }
            if (outcome === "unknown") return review("profile_insert_uncertain");

            if (!await deps.rollback(auth.userId, input.email, operationId)) {
                return review("rollback_not_confirmed");
            }
            deps.report(operationId, "profile_rejected_auth_removed");
            return outcome === "duplicate_code"
                ? json(409, { message: "This scholar ID is already in use. Enter a different scholar ID." })
                : json(503, { message: "The scholar profile could not be created. The new sign-in was removed. Try again." });
        } catch {
            if (writeStarted) return review("upstream_outcome_uncertain");
            deps.report(operationId, "upstream_unavailable");
            return json(503, { message: "Account creation is temporarily unavailable. Try again later." });
        }
    };
}
