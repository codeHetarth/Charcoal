// DOM references for the primary navigation links.
const aboutLink = document.getElementById("aboutLink");
const accountLink = document.getElementById("accountLink");
const logoLink = document.getElementById("logoLink");
const loginRegisterLink = document.getElementById("loginRegisterLink");
const contactLink = document.getElementById("contactLink");

// Controls that return the user to the landing view from secondary pages.
const aboutBackToHome = document.getElementById("aboutBackToHome");
const accountBackToHome = document.getElementById("accountBackToHome");

// Root containers for each client-side view (landing, about, and account).
const landingPage = document.getElementById("landingPage");
const aboutPage = document.getElementById("aboutPage");
const accountPage = document.getElementById("accountPage");

// Account view: authenticated and unauthenticated panels, profile fields, and logout dialogue.
const accountLoggedOut = document.getElementById("accountLoggedOut");
const accountLoggedIn = document.getElementById("accountLoggedIn");
const accountName = document.getElementById("accountName");
const accountEmail = document.getElementById("accountEmail");
const accountNameNotice = document.getElementById("accountNameNotice");
const accountEmailNotice = document.getElementById("accountEmailNotice");
const profileModal = document.getElementById("accProfileModal");
const profileForm = document.getElementById("accProfileForm");
const profileConfirmation = document.getElementById("accProfileConfirmation");
const profileConfirmBtn = document.getElementById("accProfileConfirmBtn");
const profileCancelBtn = document.getElementById("accProfileCancelBtn");
const profileError = document.getElementById("accProfileError");
const profileConfirmationPhrase = "MAKE CHANGES";
let pendingProfileChange;
let profileChangeInFlight = false;
const accountPasswordCurrent = document.getElementById("accountPasswordCurrent");
const accountPasswordNew = document.getElementById("accountPasswordNew");
const accountPasswordConfirm = document.getElementById("accountPasswordConfirm");
const accountPasswordName = document.getElementById("accountPasswordName");
const changePasswordBtn = document.getElementById("changePasswordBtn");
const accPasswordModal = document.getElementById("accPasswordModal");
const accPasswordConfirmBtn = document.getElementById("accPasswordConfirmBtn");
const accPasswordCancelBtn = document.getElementById("accPasswordCancelBtn");
const accPasswordNameHint = document.getElementById("accPasswordNameHint");
const passwordError = document.getElementById("passwordError");
let accountEmailOnFile = "";
let accountNameOnFile = "";
const accLogoutBtn = document.getElementById("accLogoutBtn");
const accLogoutModal = document.getElementById("accLogoutModal");
const accLogoutConfirmBtn = document.getElementById("accLogoutConfirmBtn");
const accLogoutCancelBtn = document.getElementById("accLogoutCancelBtn");

// Confirmation shown after an account change.
const saveModal = document.getElementById("saveModal");
const okBtn = document.getElementById("okBtn");

// Elements associated with the account-deletion confirmation dialogue.
const accDeleteBtn = document.getElementById("accDeleteBtn");
const accDeleteModal = document.getElementById("accDeleteModal");
const accDeleteConfirmBtn = document.getElementById("accDeleteConfirmBtn");
const accDeleteCancelBtn = document.getElementById("accDeleteCancelBtn");

// Collection of page sections, used to apply visibility changes in a single iteration.
const allSections = [landingPage, aboutPage, accountPage];

const landingPaths = {
  home: "/landingpage/home",
  about: "/landingpage/about",
  account: "/landingpage/account",
};

/**
 * Displays the requested view by concealing all other sections,
 * updating the document path, and resetting scroll position.
 */
function showPage(event, pageToShow, path) {
  event.preventDefault();

  allSections.forEach((page) => {
    page.classList.add("section-hidden");
  });

  pageToShow.classList.remove("section-hidden");

  // The account view is populated from the current session on each visit.
  if (pageToShow === accountPage) {
    loadAccountDetails();
  }

  history.pushState(null, "", path);

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });
}

// Bind navigation and "return home" controls to the corresponding views.
aboutLink.addEventListener("click", (event) => showPage(event, aboutPage, landingPaths.about));
accountLink.addEventListener("click", (event) => showPage(event, accountPage, landingPaths.account));
logoLink.addEventListener("click", (event) => showPage(event, landingPage, landingPaths.home));
loginRegisterLink.addEventListener("click", handleLoginRegister);
aboutBackToHome.addEventListener("click", (event) => showPage(event, landingPage, landingPaths.home));
accountBackToHome.addEventListener("click", (event) => showPage(event, landingPage, landingPaths.home));

// Correspondence between URL paths and their associated page sections.
const pathToPage = {
  home: landingPage,
  about: aboutPage,
  account: accountPage,
};

/** Restores the appropriate view from the current URL path. */
function showPageFromPath() {
  const parts = window.location.pathname.split("/").filter(Boolean);
  const section = parts[0] === "landingpage" ? (parts[1] || "home") : "home";
  const page = pathToPage[section] || landingPage;
  if (page !== accountPage && profileModal.open) profileModal.close();
  allSections.forEach((item) => item.classList.add("section-hidden"));
  page.classList.remove("section-hidden");
  if (page === accountPage) loadAccountDetails();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

showPageFromPath();
window.addEventListener("popstate", showPageFromPath);

/**
 * Resolves the Login/Register action according to session state:
 * authenticated users are directed to the account view; otherwise
 * the browser is redirected to the dedicated authentication page.
 */
async function handleLoginRegister(event) {
  event.preventDefault();

  try {
    const res = await fetch("/auth/me", {
      credentials: "include"
    });

    if (res.ok) {
      // An active session was confirmed.
      showPage(event, accountPage, landingPaths.account);
    } else {
      // No valid session; authentication is required.
      window.location.href = "auth.html";
    }

  } catch (error) {
    console.error(error);
    window.location.href = "auth.html";
  }
}

// The contact control presents the About view, which contains contact information.
contactLink.addEventListener("click", (event) => showPage(event, aboutPage, landingPaths.about));

/**
 * Retrieves the current user from the server and selects the
 * authenticated or unauthenticated account panel accordingly.
 */
async function loadAccountDetails() {
  if (!accountLoggedOut || !accountLoggedIn) return;

  accountNameNotice.textContent = "";
  accountEmailNotice.textContent = "";
  try {
    const res = await fetch("/auth/me", { credentials: "include" });
    if (!res.ok) {
      // Unauthenticated: present the logged-out panel.
      accountLoggedOut.classList.remove("account-panel-hidden");
      accountLoggedIn.classList.add("account-panel-hidden");
      return;
    }

    const user = await res.json();
    if (accountName) accountName.value = user.name;
    if (accountEmail) accountEmail.value = user.email;
    accountEmailOnFile = user.email || "";
    accountNameOnFile = user.name || "";
    accountLoggedOut.classList.add("account-panel-hidden");
    accountLoggedIn.classList.remove("account-panel-hidden");
  } catch {
    // In the event of a network or authentication failure, revert to the logged-out panel.
    accountLoggedOut.classList.remove("account-panel-hidden");
    accountLoggedIn.classList.add("account-panel-hidden");
  }
}

function promptProfileChange(key, field, savedValue, notice) {
  if (profileChangeInFlight || profileModal.open) return;

  const value = field.value.trim();
  field.value = value;
  const isEmail = key === "email";
  const fieldLabel = isEmail ? "email" : "username";
  const normalized = isEmail ? value.toLowerCase() : value;
  notice.textContent = "";
  if (!field.reportValidity()) return;
  if (normalized === (isEmail ? savedValue.toLowerCase() : savedValue)) {
    notice.textContent = `Enter a new ${fieldLabel}, then click Change.`;
    return;
  }

  pendingProfileChange = { key, value: normalized, field };
  document.getElementById("accProfileFieldLabel").textContent = fieldLabel;
  profileForm.reset();
  profileError.textContent = "";
  profileError.classList.add("hidden");
  profileConfirmBtn.disabled = true;
  profileModal.showModal();
}

document.getElementById("changeNameBtn").addEventListener("click", () => {
  promptProfileChange("name", accountName, accountNameOnFile, accountNameNotice);
});
document.getElementById("changeEmailBtn").addEventListener("click", () => {
  promptProfileChange("email", accountEmail, accountEmailOnFile, accountEmailNotice);
});
accountName.addEventListener("input", () => {
  accountNameNotice.textContent = "";
});
accountEmail.addEventListener("input", () => {
  accountEmailNotice.textContent = "";
});
profileConfirmation.addEventListener("input", () => {
  profileConfirmBtn.disabled = profileConfirmation.value !== profileConfirmationPhrase;
});
profileCancelBtn.addEventListener("click", () => profileModal.close());
profileModal.addEventListener("cancel", (event) => {
  if (profileChangeInFlight) event.preventDefault();
});

profileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!profileModal.open || profileChangeInFlight ||
      profileConfirmation.value !== profileConfirmationPhrase) return;

  const { key, value, field } = pendingProfileChange;
  profileChangeInFlight = true;
  profileConfirmBtn.disabled = true;
  profileCancelBtn.disabled = true;
  profileConfirmation.readOnly = true;
  profileError.classList.add("hidden");

  try {
    const res = await fetch("/auth/me", {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value, confirmation: profileConfirmation.value }),
    });
    const user = await res.json();
    if (!res.ok) {
      profileError.textContent = user.error || "Failed to save changes.";
      profileError.classList.remove("hidden");
      return;
    }

    field.value = user[key];
    if (key === "name") accountNameOnFile = user.name;
    if (key === "email") accountEmailOnFile = user.email;

    profileModal.close();
    if (!accountPage.classList.contains("section-hidden")) {
      showAccountSaveMessage(user.pendingEmail
        ? `Check ${user.pendingEmail} to confirm your new email. Until then, sign in with ${user.email}.`
        : key === "name" ? "Your username has been changed." : "Your email has been changed.");
    }
  } catch {
    profileError.textContent = "Could not save your changes. Please try again.";
    profileError.classList.remove("hidden");
  } finally {
    profileChangeInFlight = false;
    profileConfirmation.readOnly = false;
    profileCancelBtn.disabled = false;
    profileConfirmBtn.disabled = profileConfirmation.value !== profileConfirmationPhrase;
  }
});

function showAccountSaveMessage(message) {
  document.getElementById("saveModalText").textContent = message;
  saveModal.style.display = "flex";
}

// Reveals the logout confirmation dialogue. //
function showAccLogoutModal() {
  accLogoutModal.classList.remove("hidden");
}

// Hides the logout confirmation dialogue. //
function hideAccLogoutModal() {
  accLogoutModal.classList.add("hidden");
}

if (accLogoutBtn) accLogoutBtn.addEventListener("click", showAccLogoutModal);
if (accLogoutCancelBtn) accLogoutCancelBtn.addEventListener("click", hideAccLogoutModal);

// Terminates the server session and subsequently refreshes the account view. //
async function logoutAccount() {
  await fetch("/auth/logout", { method: "POST", credentials: "include" });
  await loadAccountDetails();
}

if (accLogoutConfirmBtn) {
  accLogoutConfirmBtn.addEventListener("click", logoutAccount)
}

// Dismissal of the logout dialogue when the overlay (outside the modal) is selected.
if (accLogoutModal) {
  accLogoutModal.addEventListener("click", (e) => {
    if (e.target === accLogoutModal) hideAccLogoutModal();
  });
}

// Keyboard support: Escape dismisses the dialogue; Enter confirms logout.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && accLogoutModal && !accLogoutModal.classList.contains("hidden")) {
    hideAccLogoutModal();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && accLogoutModal && !accLogoutModal.classList.contains("hidden")) {
    logoutAccount();
  }
});

function showPasswordError(message) {
  if (!passwordError) return;
  passwordError.textContent = message;
  passwordError.classList.remove("hidden");
}

function clearPasswordForm() {
  if (accountPasswordCurrent) accountPasswordCurrent.value = "";
  if (accountPasswordNew) accountPasswordNew.value = "";
  if (accountPasswordConfirm) accountPasswordConfirm.value = "";
  if (accountPasswordName) accountPasswordName.value = "";
  if (passwordError) {
    passwordError.textContent = "";
    passwordError.classList.add("hidden");
  }
}

function expectedPasswordName() {
  return (accountNameOnFile || (accountName ? accountName.value : "")).trim().toUpperCase();
}

function showAccPasswordModal() {
  clearPasswordForm();
  const expected = expectedPasswordName();
  if (accPasswordNameHint) {
    accPasswordNameHint.textContent = expected
      ? `Type ${expected} to save the changes.`
      : "Type your username to save the changes.";
  }
  if (accountPasswordName) accountPasswordName.placeholder = expected || "USERNAME";
  accPasswordModal.classList.remove("hidden");
  if (accountPasswordCurrent) accountPasswordCurrent.focus();
}

function hideAccPasswordModal() {
  accPasswordModal.classList.add("hidden");
  clearPasswordForm();
}

if (changePasswordBtn) changePasswordBtn.addEventListener("click", showAccPasswordModal);
if (accPasswordCancelBtn) accPasswordCancelBtn.addEventListener("click", hideAccPasswordModal);

if (accPasswordModal) {
  accPasswordModal.addEventListener("click", (event) => {
    if (event.target === accPasswordModal) hideAccPasswordModal();
  });
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && accPasswordModal && !accPasswordModal.classList.contains("hidden")) {
    hideAccPasswordModal();
  }
});

let passwordChangeInFlight = false;

async function changeAccountPassword() {
  if (passwordChangeInFlight) return;
  if (passwordError) {
    passwordError.classList.add("hidden");
    passwordError.textContent = "";
  }

  const currentPassword = accountPasswordCurrent ? accountPasswordCurrent.value : "";
  const newPassword = accountPasswordNew ? accountPasswordNew.value : "";
  const confirmPassword = accountPasswordConfirm ? accountPasswordConfirm.value : "";
  const typedName = accountPasswordName ? accountPasswordName.value.trim() : "";
  const expectedName = expectedPasswordName();

  if (!currentPassword || !newPassword || !confirmPassword) {
    showPasswordError("Enter your current password, a new password, and the confirmation.");
    return;
  }
  if (newPassword !== confirmPassword) {
    showPasswordError("New password and confirmation do not match.");
    return;
  }

  const policyError = passwordPolicyError(newPassword, {
    email: accountEmailOnFile,
    name: accountNameOnFile || (accountName ? accountName.value : ""),
  });
  if (policyError) {
    showPasswordError(policyError);
    return;
  }

  if (!expectedName || typedName !== expectedName) {
    showPasswordError("Type your username to save the changes.");
    return;
  }

  passwordChangeInFlight = true;
  accPasswordConfirmBtn.disabled = true;
  const originalText = accPasswordConfirmBtn.textContent;
  accPasswordConfirmBtn.textContent = "Saving...";

  try {
    const res = await fetch("/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ currentPassword, newPassword }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showPasswordError(data.error || "Failed to change password.");
      return;
    }

    hideAccPasswordModal();
    showAccountSaveMessage("Your password has been changed.");
  } catch (err) {
    console.error("Change password error:", err);
    showPasswordError("Network error. Please try again.");
  } finally {
    passwordChangeInFlight = false;
    accPasswordConfirmBtn.disabled = false;
    accPasswordConfirmBtn.textContent = originalText;
  }
}

if (accPasswordConfirmBtn) accPasswordConfirmBtn.addEventListener("click", changeAccountPassword);

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && accPasswordModal && !accPasswordModal.classList.contains("hidden")) {
    changeAccountPassword();
  }
});

okBtn.addEventListener("click", () => {saveModal.style.display = "none"});

// Dismissal of the save-success dialogue when the overlay is selected.
saveModal.addEventListener("click", (event) => {
  if (event.target === saveModal) {
    saveModal.style.display = "none";
  }
});

// Reveals the account-deletion confirmation dialogue. //
function showAccDeleteModal() {
  accDeleteModal.classList.remove("hidden");
}

// Hides the account-deletion confirmation dialogue. //
function hideAccDeleteModal() {
  accDeleteModal.classList.add("hidden");
}

if (accDeleteBtn) accDeleteBtn.addEventListener("click", showAccDeleteModal);
if (accDeleteCancelBtn) accDeleteCancelBtn.addEventListener("click", hideAccDeleteModal);

// Dismissal of the deletion dialogue when the overlay is selected.
if (accDeleteModal) {
  accDeleteModal.addEventListener("click", (e) => {
    if (e.target === accDeleteModal) hideAccDeleteModal();
  });
}

// Escape dismisses the deletion dialogue whilst it remains visible.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && accDeleteModal && !accDeleteModal.classList.contains("hidden")) {
    hideAccDeleteModal();
  }
});

/**
 * Permanently removes the user account via the server and, upon success,
 * returns the interface to the landing view.
 */
async function deleteAccount() {
  const deleteError = document.getElementById("accDeleteError");
  const currentPassword = document.getElementById("accDeletePassword")?.value || "";
  if (deleteError) {
    deleteError.textContent = "";
    deleteError.classList.add("hidden");
  }
  if (!currentPassword) {
    if (deleteError) {
      deleteError.textContent = "Enter your current password to delete this account.";
      deleteError.classList.remove("hidden");
    }
    return;
  }
  try {
    const res = await fetch("/auth/me", {
      method: "DELETE",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (deleteError) {
        deleteError.textContent = data.error || "Could not delete the account.";
        deleteError.classList.remove("hidden");
      }
      return;
    }
    hideAccDeleteModal();
    await loadAccountDetails();
    showPage({ preventDefault(){} }, landingPage, landingPaths.home);
  } catch (err) {
    console.error("Delete account error:", err);
  }
}

if (accDeleteConfirmBtn) {
  accDeleteConfirmBtn.addEventListener("click", deleteAccount);
}

// Enter confirms deletion whilst the corresponding dialogue remains visible.
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && accDeleteModal && !accDeleteModal.classList.contains("hidden")) {
    deleteAccount();
  }
});
