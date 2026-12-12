import assert from "node:assert/strict";
import test from "node:test";
import { createScholarHandler, type Dependencies } from "./handler.ts";

const origin = "https://lab.example.test";
const account = {
    name: "Test Scholar",
    scholarCode: "Lab-2026/01",
    email: "SC@EXAMPLE.TEST",
    password: "fixture-password"
};

function request(body: unknown = account, headers: Record<string, string> = {}) {
    return new Request("http://localhost/create-scholar", {
        method: "POST",
        headers: { Origin: origin, Authorization: "Bearer fixture", "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body)
    });
}

function fixture(overrides: Partial<Dependencies> = {}) {
    const actions: string[] = [];
    const deps: Dependencies = {
        authorize: async (token) => {
            actions.push("authorize");
            assert.equal(token, "fixture");
            return { status: "allowed" };
        },
        createAuth: async (input) => {
            actions.push("auth");
            assert.equal(input.email, "sc@example.test");
            assert.equal(input.password, account.password);
            return { status: "created", userId: "new-auth-fixture" };
        },
        insertProfile: async (userId, name, code, token) => {
            actions.push("profile");
            assert.equal(userId, "new-auth-fixture");
            assert.equal(name, account.name);
            assert.equal(code, account.scholarCode);
            assert.equal(token, "fixture");
            return "created";
        },
        rollback: async () => { actions.push("rollback"); return true; },
        report: (_id, note) => { actions.push(note); },
        ...overrides
    };
    return { actions, handle: createScholarHandler(deps, new Set([origin])) };
}

test("anonymous, unapproved origin and unauthorized callers cannot write", async () => {
    const { handle, actions } = fixture();
    assert.equal((await handle(request(account, { Authorization: "" }))).status, 401);
    assert.equal((await handle(request(account, { Origin: "https://elsewhere.example.test" }))).status, 403);
    assert.deepEqual(actions, []);
    for (const [status, expected] of [["invalid", 401], ["denied", 403]] as const) {
        const denied = fixture({ authorize: async () => ({ status }) });
        assert.equal((await denied.handle(request())).status, expected);
        assert.deepEqual(denied.actions, []);
    }
});

test("invalid fields and additional properties are rejected before Auth creation", async () => {
    const { handle, actions } = fixture();
    const invalid = [
        { name: account.name, email: account.email, password: account.password },
        { ...account, role: "admin" },
        { ...account, name: " " },
        { ...account, scholarCode: " " },
        { ...account, scholarCode: "X".repeat(65) },
        { ...account, scholarCode: "A\nB" },
        { ...account, email: "wrong" },
        { ...account, password: "short" },
        { ...account, password: "🔑".repeat(19) },
        { ...account, name: "X".repeat(4200) }
    ];
    for (const body of invalid) assert.equal((await handle(request(body))).status, 400);
    assert.deepEqual(actions, Array(invalid.length).fill("authorize"));
});

test("provisions with the supplied scholar ID and returns only the status and ID", async () => {
    const { handle, actions } = fixture();
    const res = await handle(request({ ...account, scholarCode: "  " + account.scholarCode + "  " }));
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { status: "created", scholarCode: account.scholarCode });
    assert.deepEqual(actions, ["authorize", "auth", "profile"]);
});

test("an existing email never leads to a profile insert or account deletion", async () => {
    const original = fixture({ createAuth: async () => ({ status: "duplicate" }) });
    const res = await original.handle(request());
    assert.equal(res.status, 409);
    assert.match((await res.json()).message, /already uses this email/);
    assert.deepEqual(original.actions, ["authorize"]);
});

test("a duplicate scholar ID causes one insert attempt and compensates only the new UUID", async () => {
    let attempts = 0;
    let rollbackCount = 0;
    const duplicate = fixture({
        insertProfile: async () => { attempts += 1; return "duplicate_code"; },
        rollback: async (id, email, operationId) => {
            assert.equal(id, "new-auth-fixture");
            assert.equal(email, "sc@example.test");
            assert.match(operationId, /^[0-9a-f-]{36}$/);
            rollbackCount += 1;
            return true;
        }
    });
    const res = await duplicate.handle(request());
    assert.equal(res.status, 409);
    assert.match((await res.json()).message, /scholar ID is already in use/);
    assert.equal(attempts, 1);
    assert.equal(rollbackCount, 1);
});

test("on a definite profile rejection the new Auth user is removed when safe", async () => {
    const rejected = fixture({ insertProfile: async () => "rejected" });
    const res = await rejected.handle(request());
    assert.equal(res.status, 503);
    assert.match((await res.json()).message, /new sign-in was removed/);
    assert.ok(rejected.actions.includes("rollback"));
});

test("uncertain writes never trigger deletion and failed cleanup yields a review reference", async () => {
    const unknownAuth = fixture({ createAuth: async () => ({ status: "unknown" }) });
    const unknownProfile = fixture({ insertProfile: async () => "unknown" });
    let rollbackCount = 0;
    const rollbackConflict = fixture({
        insertProfile: async () => "duplicate_code",
        rollback: async () => { rollbackCount += 1; return false; }
    });
    for (const { handle, actions } of [unknownAuth, unknownProfile, rollbackConflict]) {
        const result = await handle(request());
        assert.equal(result.status, 503);
        assert.match((await result.json()).reference, /^[0-9a-f-]{36}$/);
        assert.ok(!actions.includes("rollback"));
    }
    assert.equal(rollbackCount, 1);
});
