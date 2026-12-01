const forgotPasswordForm = document.getElementById("forgotPasswordForm");
const contactAddress = "contact.charcoalnotes@gmail.com";

/**
 * Submits the address and shows the server's reply. While mail is off, that
 * reply names the contact address. When mail is on, it says a reset link was sent.
 * The reply does not reveal whether an account exists.
 */
forgotPasswordForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = forgotPasswordForm.email.value;
    const response = await fetch("/auth/forgot-password", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ email })
    });
    const data = await response.json().catch(() => ({}));
    const text = data.message || "If an account exists, a password reset link has been sent.";

    const view = document.getElementById("forgot-password-view");
    view.replaceChildren();

    const message = document.createElement("div");
    message.className = "forgot-password-email";
    const heading = document.createElement("h1");
    heading.textContent = text.startsWith("If an account exists") ? "Check your email" : "Forgot Password";
    const paragraph = document.createElement("p");
    text.split(contactAddress).forEach((part, index, parts) => {
        paragraph.append(part);
        if (index < parts.length - 1) {
            const link = document.createElement("a");
            link.className = "contact-address";
            link.href = "mailto:" + contactAddress;
            link.textContent = contactAddress;
            paragraph.append(link);
        }
    });
    message.append(heading, paragraph);

    const back = document.createElement("div");
    back.className = "forgot-password-div3";
    const loginLink = document.createElement("a");
    loginLink.href = "/auth/login";
    loginLink.textContent = "Back to Login";
    back.append(loginLink);

    view.append(message, back);
});
