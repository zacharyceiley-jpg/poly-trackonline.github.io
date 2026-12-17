/* Deluxe account bridge and Polytrack cloud profile sync. */
(() => {
  "use strict";
  const config = window.SUD_CONFIG;
  if (!config?.supabaseUrl || !config?.supabasePublishableKey || !window.supabase?.createClient) {
    console.error("Deluxe sign-in could not start: Supabase configuration or SDK is missing.");
    return;
  }

  const deluxeAuthClient = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }
  );
  window.deluxeAuthClient = deluxeAuthClient;

  const byId = (id) => document.getElementById(id);
  const button = byId("deluxeAccountButton");
  const modal = byId("deluxeAuthModal");
  const form = byId("deluxeAuthForm");
  const emailInput = byId("deluxeAuthEmail");
  const passwordInput = byId("deluxeAuthPassword");
  const message = byId("deluxeAuthMessage");
  const submit = byId("deluxeAuthSubmit");
  const PROFILE_KEY_PREFIX = "polytrack_v4_prod_user_";
  const originalSetItem = Storage.prototype.setItem;
  const originalRemoveItem = Storage.prototype.removeItem;
  let currentUser = null;
  let currentUsername = null;
  let restoringCloudProfiles = false;
  let cloudWriteQueue = Promise.resolve();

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

  function profileKey(slot) {
    return PROFILE_KEY_PREFIX + String(slot);
  }

  function queueCloudSave(slot, profile) {
    if (!currentUser || restoringCloudProfiles || !profile ||
        typeof profile.token !== "string" || typeof profile.carColors !== "string") return;
    const userId = currentUser.id;
    const row = {
      user_id: userId,
      slot: Number(slot),
      polytrack_token: profile.token,
      nickname: profile.nickname || currentUsername || "Anonymous",
      car_colors: profile.carColors,
      updated_at: new Date().toISOString()
    };
    cloudWriteQueue = cloudWriteQueue.then(async () => {
      if (currentUser?.id !== userId) return;
      const { error } = await deluxeAuthClient.from("polytrack_profiles").upsert(row, { onConflict: "user_id,slot" });
      if (error) console.warn("Polytrack cloud save failed:", error.message);
    }).catch((error) => console.warn("Polytrack cloud save failed:", error));
  }

  // Mirror Polytrack's own local profile saves to the signed-in Deluxe account.
  Storage.prototype.setItem = function(key, value) {
    let storedValue = String(value);
    if (typeof key === "string" && /^polytrack_v4_prod_user_[0-2]$/.test(key)) {
      try {
        const profile = JSON.parse(storedValue);
        if (currentUser && (!profile.nickname || profile.nickname === "Anonymous")) {
          profile.nickname = currentUsername || profile.nickname;
          storedValue = JSON.stringify(profile);
        }
        originalSetItem.call(this, key, storedValue);
        queueCloudSave(Number(key.slice(PROFILE_KEY_PREFIX.length)), profile);
        return;
      } catch (error) {
        console.warn("Could not sync Polytrack profile:", error);
      }
    }
    return originalSetItem.call(this, key, storedValue);
  };

  Storage.prototype.removeItem = function(key) {
    const result = originalRemoveItem.call(this, key);
    if (typeof key === "string" && /^polytrack_v4_prod_user_[0-2]$/.test(key) && currentUser && !restoringCloudProfiles) {
      const userId = currentUser.id;
      const slot = Number(key.slice(PROFILE_KEY_PREFIX.length));
      cloudWriteQueue = cloudWriteQueue.then(async () => {
        if (currentUser?.id !== userId) return;
        const { error } = await deluxeAuthClient.from("polytrack_profiles").delete().eq("user_id", userId).eq("slot", slot);
        if (error) console.warn("Polytrack cloud profile deletion failed:", error.message);
      }).catch((error) => console.warn("Polytrack cloud profile deletion failed:", error));
    }
    return result;
  };

  async function syncCloudProfiles(user, reloadIfChanged = false) {
    if (!user) return false;
    currentUser = user;
    const { data: profile, error: profileError } = await deluxeAuthClient
      .from("profiles").select("username").eq("id", user.id).maybeSingle();
    currentUsername = profile?.username || user.email?.split("@")[0] || "Deluxe member";
    if (profileError) console.warn("Deluxe profile lookup:", profileError.message);

    const { data: cloudRows, error } = await deluxeAuthClient
      .from("polytrack_profiles")
      .select("slot,polytrack_token,nickname,car_colors")
      .eq("user_id", user.id);
    if (error) {
      console.error("Could not load Polytrack cloud profiles:", error.message);
      return false;
    }

    let changed = false;
    const pendingSaves = [];
    restoringCloudProfiles = true;
    try {
      const cloudBySlot = new Map((cloudRows || []).map((row) => [Number(row.slot), row]));
      for (let slot = 0; slot < 3; slot++) {
        const key = profileKey(slot);
        let local = null;
        try {
          const raw = localStorage.getItem(key);
          if (raw) local = JSON.parse(raw);
        } catch (_) {}

        const cloud = cloudBySlot.get(slot);
        if (cloud) {
          const restored = {
            token: cloud.polytrack_token || local?.token || "",
            nickname: cloud.nickname === "Anonymous" ? currentUsername : cloud.nickname,
            carColors: cloud.car_colors
          };
          if (restored.token && restored.carColors) {
            const next = JSON.stringify(restored);
            if (localStorage.getItem(key) !== next) {
              originalSetItem.call(localStorage, key, next);
              changed = true;
            }
            if (cloud.nickname === "Anonymous") pendingSaves.push({ slot, profile: restored });
          }
        } else if (local?.token && local?.carColors) {
          if (!local.nickname || local.nickname === "Anonymous") {
            local.nickname = currentUsername;
            originalSetItem.call(localStorage, key, JSON.stringify(local));
            changed = true;
          }
          pendingSaves.push({ slot, profile: local });
        }
      }
    } finally {
      restoringCloudProfiles = false;
    }

    for (const item of pendingSaves) queueCloudSave(item.slot, item.profile);
    await cloudWriteQueue;
    if (changed && reloadIfChanged) {
      const flag = "polytrack_cloud_bootstrap_" + user.id;
      if (sessionStorage.getItem(flag) !== "1") {
        sessionStorage.setItem(flag, "1");
        window.location.reload();
      }
    }
    return changed;
  }

  async function renderAccount(user) {
    currentUser = user || null;
    window.deluxeCurrentUser = currentUser;
    if (!currentUser) {
      currentUsername = null;
      window.deluxeUsername = null;
      button.textContent = "Sign in with Deluxe";
      button.classList.remove("is-signed-in");
      button.title = "Sign in using your Secret Unblocked Deluxe account";
      byId("deluxeAuthSignedIn").hidden = true;
      form.hidden = false;
      return;
    }

    const { data: profile, error } = await deluxeAuthClient
      .from("profiles").select("username").eq("id", currentUser.id).maybeSingle();
    currentUsername = profile?.username || currentUser.email?.split("@")[0] || "Deluxe member";
    window.deluxeUsername = currentUsername;
    if (error) console.warn("Deluxe profile lookup:", error.message);
    if (currentUser?.id !== user.id) return;
    button.textContent = currentUsername;
    button.classList.add("is-signed-in");
    button.title = "Signed in with Deluxe — click to manage your account";
    byId("deluxeAuthSignedIn").hidden = false;
    byId("deluxeAuthUsername").textContent = currentUsername;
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
    setMessage("Loading your Polytrack cloud profiles…", true);
    await syncCloudProfiles(data.user, false);
    window.location.reload();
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

  deluxeAuthClient.auth.onAuthStateChange((event, session) => {
    window.setTimeout(() => {
      if (event === "SIGNED_OUT") renderAccount(null);
      else if (session?.user) renderAccount(session.user);
    }, 0);
  });

  deluxeAuthClient.auth.getSession()
    .then(async ({ data, error }) => {
      if (error) console.warn("Could not restore Deluxe session:", error.message);
      const user = data?.session?.user || null;
      await renderAccount(user);
      if (user) await syncCloudProfiles(user, true);
    })
    .catch((error) => console.error("Deluxe session restore failed:", error));
})();
