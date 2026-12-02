
document.addEventListener("DOMContentLoaded", function () {

    console.log("AGRM Admin Dashboard loaded successfully.");

    const supabaseClient = window.agrmSupabase;

    const loginForm = document.getElementById("loginForm");
    const loginMessage = document.getElementById("loginMessage");
    const loginSection = document.getElementById("loginSection");
    const adminContainer = document.querySelector(".admin-container");

    if (!supabaseClient) {
        console.error("Supabase connection not initialized.");
        return;
    }

    console.log("AGRM Supabase connection initialized.");
    const forgotPasswordButton = document.getElementById("forgotPasswordButton");

if (forgotPasswordButton) {
    forgotPasswordButton.addEventListener("click", async function () {

        const email = "gowthamvarmamanthena@gmail.com";

        loginMessage.textContent = "Sending password reset email...";

        try {
            const { error } =
                await supabaseClient.auth.resetPasswordForEmail(email, {
                    redirectTo: "https://gowthamvarma-hub.github.io/agri-robotic-lab/reset-password.html"
                });

            if (error) {
                loginMessage.textContent = error.message;
                return;
            }

            loginMessage.textContent =
                "Password reset email sent. Please check your inbox.";

        } catch (error) {
            console.error("Password reset error:", error);
            loginMessage.textContent =
                "Unable to send reset email. Please try again.";
        }

    });
}

    loginForm.addEventListener("submit", async function (event) {

        event.preventDefault();

        const username = document.getElementById("username").value.trim();
        const password = document.getElementById("password").value;

        loginMessage.textContent = "Checking login...";

        try {

            // Find the user's internal email using their username
            const { data: profile, error: profileError } =
                await supabaseClient
                    .from("admin_profiles")
                    .select("user_id, role, active")
                    .eq("username", username)
                    .eq("active", true)
                    .single();

            if (profileError || !profile) {
                loginMessage.textContent = "Invalid username or password.";
                return;
            }

            // Sign in using the confirmed Supabase email
            const email = "gowthamvarmamanthena@gmail.com";

            const { data, error } =
                await supabaseClient.auth.signInWithPassword({
                    email: email,
                    password: password
                });

            if (error || !data.user ||
                data.user.id !== profile.user_id) {

                loginMessage.textContent =
                    "Invalid username or password.";

                return;
            }

            loginMessage.textContent = "Login successful!";

            loginSection.style.display = "none";
            adminContainer.style.display = "block";

            console.log("Admin logged in:", profile.role);

        } catch (error) {

            console.error("Login error:", error);
            loginMessage.textContent =
                "Something went wrong. Please try again.";

        }

    });

});
