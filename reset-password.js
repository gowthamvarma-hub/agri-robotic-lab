
document.addEventListener("DOMContentLoaded", function () {

    const supabaseClient = window.agrmSupabase;

    const resetForm = document.getElementById("resetPasswordForm");
    const resetMessage = document.getElementById("resetMessage");

    if (!supabaseClient) {
        resetMessage.textContent = "Supabase connection failed.";
        return;
    }

    resetForm.addEventListener("submit", async function (event) {

        event.preventDefault();

        const newPassword =
            document.getElementById("newPassword").value;

        const confirmPassword =
            document.getElementById("confirmPassword").value;

        if (newPassword.length < 8) {
            resetMessage.textContent =
                "Password must contain at least 8 characters.";
            return;
        }

        if (newPassword !== confirmPassword) {
            resetMessage.textContent =
                "Passwords do not match.";
            return;
        }

        resetMessage.textContent = "Updating password...";

        try {

            const { error } =
                await supabaseClient.auth.updateUser({
                    password: newPassword
                });

            if (error) {
                resetMessage.textContent = error.message;
                return;
            }

            resetMessage.textContent =
                "Password updated successfully! You can now log in.";

            resetForm.reset();

        } catch (error) {

            console.error("Password update error:", error);

            resetMessage.textContent =
                "Unable to update password. Please try again.";

        }

    });

});
