const confirmEmailForm = document.getElementById("confirmEmailForm");

function showExpiredMessage() {
    document.getElementById("confirm-email-view").innerHTML = `
        <div class="forgot-password-email">
            <h1>Link expired</h1>
            <p>This confirmation link is invalid or has expired. Register again to receive a new one.</p>
        </div>
        <div class="forgot-password-div3">
            <a href="/auth/register">Back to Register</a>
        </div>
    `;
}

(async () => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");

    if (!token) {
        showExpiredMessage();
        return;
    }

    const res = await fetch(`/auth/verify-email-token?token=${encodeURIComponent(token)}`);
    const data = await res.json();

    if (!data.valid) {
        showExpiredMessage();
    }
})();

confirmEmailForm.addEventListener("input", (e) => {
    if (e.target.name === "password" || e.target.name === "confirmPassword") {
        confirmEmailForm.password.setCustomValidity("");
        confirmEmailForm.confirmPassword.setCustomValidity("");
    }
});

confirmEmailForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const name = confirmEmailForm.name.value.trim();
    const password = confirmEmailForm.password.value;
    const confirmPassword = confirmEmailForm.confirmPassword.value;
    const policyError = passwordPolicyError(password, { name });

    if (!name) {
        confirmEmailForm.name.setCustomValidity("Name is required");
        confirmEmailForm.name.reportValidity();
        return;
    }
    confirmEmailForm.name.setCustomValidity("");

    if (policyError) {
        confirmEmailForm.password.setCustomValidity(policyError);
        confirmEmailForm.password.reportValidity();
        return;
    }
    confirmEmailForm.password.setCustomValidity("");

    if (password !== confirmPassword) {
        confirmEmailForm.confirmPassword.setCustomValidity("Passwords do not match");
        confirmEmailForm.confirmPassword.reportValidity();
        return;
    }
    confirmEmailForm.confirmPassword.setCustomValidity("");

    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");

    const response = await fetch("/auth/confirm-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, name, password })
    });

    const data = await response.json();

    if (!response.ok) {
        alert(data.error || "Something went wrong. Please try again.");
        return;
    }

    document.getElementById("confirm-email-view").innerHTML = `
        <div class="forgot-password-email">
            <h1>Email confirmed</h1>
            <p>Your email has been confirmed. You can sign in.</p>
        </div>
        <div class="forgot-password-div3">
            <a href="/auth/login">Back to Login</a>
        </div>
    `;
});
