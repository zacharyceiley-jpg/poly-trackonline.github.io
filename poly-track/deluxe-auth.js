/* Deluxe account bridge for Polytrack. Uses the same Supabase project as Secret Unblocked Deluxe. */
(() => {
  "use strict";
  const config = window.SUD_CONFIG;
  if (!config?.supabaseUrl || !config?.supabasePublishableKey || !window.supabase?.createClient) {
    console.error("Deluxe sign-in could not start: Supabase configuration or SDK is missing.");
    return;
  }

  // Supabase persists the session in localStorage by default, so it survives reloads.
  const deluxeAuthClient = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
  );

  const byId = (id) => document.getElementById(id);
  const button = byId("deluxeAccountButton");
  const modal = byId("deluxeAuthModal");
  const form = byId("deluxeAuthForm");
  const emailInput = byId("deluxeAuthEmail");
  const passwordInput = byId("deluxeAuthPassword");
  const message = byId("deluxeAuthMessage");
  const submit = byId("deluxeAuthSubmit");
  let currentUser = null;

  function setMessage(text, good = false) {
    message.textContent = text || "";
    message.dataset.state = good ? "success" : "error";
  }

  function openModal() {
    modal.hidden = false;
    modal.setAttribute("aria-hidden", "false");
    setMessage("");
    if (currentUser) {
      passwordInput.value = "";
      passwordInput.blur();
    } else {
      emailInput.focus();
    }
  }

  function closeModal() {
    modal.hidden = true;
    modal.setAttribute("aria-hidden", "true");
    setMessage("");
  }

  async function renderAccount(user) {
    currentUser = user || null;
    if (!currentUser) {
      button.textContent = "Sign in with Deluxe";
      button.classList.remove("is-signed-in");
      button.title = "Sign in using your Secret Unblocked Deluxe account";
      byId("deluxeAuthSignedIn").hidden = true;
      form.hidden = false;
      return;
    }

    let username = currentUser.user_metadata?.username || currentUser.email?.split("@")[0] || "Deluxe member";
    const { data: profile, error } = await deluxeAuthClient
      .from("profiles")
      .select("username")
      .eq("id", currentUser.id)
      .maybeSingle();

    if (profile?.username) username = profile.username;
    if (error) console.warn("Deluxe profile lookup:", error.message);

    // Ignore a late profile response if the account changed while it was loading.
    if (currentUser?.id !== user.id) return;
    button.textContent = username;
    button.classList.add("is-signed-in");
    button.title = "Signed in with Deluxe — click to manage your account";
    byId("deluxeAuthSignedIn").hidden = false;
    byId("deluxeAuthUsername").textContent = username;
    byId("deluxeAuthEmailLabel").textContent = user.email || "";
    form.hidden = true;
  }

  button.addEventListener("click", openModal);
  byId("deluxeAuthClose").addEventListener("click", closeModal);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) closeModal();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) {
      setMessage("Enter your Deluxe email and password.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Signing in…";
    setMessage("Connecting to Deluxe…");
    const { data, error } = await deluxeAuthClient.auth.signInWithPassword({ email, password });
    submit.disabled = false;
    submit.textContent = "Sign in";
    if (error) {
      setMessage(error.message);
      return;
    }
    passwordInput.value = "";
    await renderAccount(data.user);
    setMessage("You're signed in with Deluxe.", true);
    window.setTimeout(closeModal, 700);
  });

  byId("deluxeAuthSignOut").addEventListener("click", async () => {
    const signOutButton = byId("deluxeAuthSignOut");
    signOutButton.disabled = true;
    const { error } = await deluxeAuthClient.auth.signOut();
    signOutButton.disabled = false;
    if (error) {
      setMessage(error.message);
      return;
    }
    await renderAccount(null);
    setMessage("Signed out of Deluxe.", true);
    window.setTimeout(closeModal, 600);
  });

  deluxeAuthClient.auth.onAuthStateChange((_event, session) => {
    // Defer profile reads so they do not run inside Supabase's auth callback lock.
    window.setTimeout(() => renderAccount(session?.user || null), 0);
  });

  deluxeAuthClient.auth.getSession()
    .then(({ data, error }) => {
      if (error) console.warn("Could not restore Deluxe session:", error.message);
      return renderAccount(data?.session?.user || null);
    })
    .catch((error) => console.error("Deluxe session restore failed:", error));
})();
