
const SUPABASE_URL = "https://lxtcqdzmzausfmjqevxd.supabase.co";

const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YztjXSCcnyhKQOFq78B4cg_bCCIW6_Y";

window.agrmSupabase = supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY
);
