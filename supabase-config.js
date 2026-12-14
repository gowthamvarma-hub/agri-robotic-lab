
const SUPABASE_URL = "https://lxtcqdzmzausfmjqevxd.supabase.co";

const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YztjXSCcnyhKQOFq78B4cg_bCCIW6_Y";

window.agrmSupabase = supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    { auth: { detectSessionInUrl: false } }
);

// Password recovery uses the same project and a separate, browser-bound PKCE session.
window.createAgrmRecoveryClient = () => supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    { auth: {
        flowType: "pkce",
        storageKey: "agrm-password-recovery",
        detectSessionInUrl: false,
        autoRefreshToken: false
    } }
);
