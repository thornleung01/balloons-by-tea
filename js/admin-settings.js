/* Contact details on the Website screen (site_settings table): phone, email,
   WhatsApp and social links. Only these keys are ever written, and only the
   ones that changed, so the website text, colours and search settings saved
   in the same table stay as they are. Uses helpers from js/admin-core.js. */

const SETTINGS_KEYS = [
  "contact_phone", "contact_email", "contact_whatsapp",
  "social_instagram", "social_rednote", "social_tiktok", "social_youtube"
];

/* Values as last successfully loaded from the database (key -> value), or
   null if no load has succeeded yet. Save is disabled until it's set, and
   Save only writes fields that differ from it. Both guard the same
   failure: if the settings read failed, the form would be full of blanks
   and black colour-picker defaults, and saving every key from it would
   wipe the homepage text, contact details and theme across the live site. */
let settingsBaseline = null;

function settingsFormIsDirty() {
  if (!settingsBaseline) return false;
  return SETTINGS_KEYS.some((key) => document.getElementById(`s-${key}`).value !== settingsBaseline[key]);
}

/* ----- Validation & normalization -----
   Each normalizer turns obvious shorthand into the stored form (an
   @handle into a profile URL, a bare number into a wa.me link). Each
   validator returns an error message, or "" when the value is fine. Blank
   is always allowed: it means "keep the page's built-in value". */
const SOCIAL_PROFILE_BASES = {
  social_instagram: { base: "https://www.instagram.com/", suffix: "/", host: "instagram.com", name: "Instagram" },
  social_tiktok: { base: "https://www.tiktok.com/@", suffix: "", host: "tiktok.com", name: "TikTok" },
  social_youtube: { base: "https://www.youtube.com/@", suffix: "", host: "youtube.com", name: "YouTube" },
  social_rednote: { base: null, host: "xiaohongshu.com", name: "RedNote" }
};

function looksLikeBareUrl(v) {
  return /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(v);
}

function parseHttpUrl(v) {
  try {
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u : null;
  } catch (e) {
    return null;
  }
}

function normalizeSettingValue(key, raw) {
  const v = String(raw == null ? "" : raw).trim();
  if (!v) return "";
  if (key === "contact_email") return v.replace(/^mailto:/i, "");
  if (key === "contact_whatsapp") {
    if (/^[+\d\s().-]+$/.test(v)) {
      const digits = v.replace(/\D/g, "");
      if (digits.length >= 7 && digits.length <= 15) return `https://wa.me/${digits}`;
      return v;
    }
    if (looksLikeBareUrl(v)) return `https://${v}`;
    return v;
  }
  const social = SOCIAL_PROFILE_BASES[key];
  if (social) {
    if (social.base && /^@?[A-Za-z0-9._-]{1,60}$/.test(v) && !v.includes("..") && !/\.(com|net|org|cn)$/i.test(v)) {
      return social.base + v.replace(/^@/, "") + social.suffix;
    }
    if (looksLikeBareUrl(v)) return `https://${v}`;
    return v;
  }
  return raw; // keep exactly what was typed
}

/* Returns { error, warning } for one key's (already normalized) value. */
function validateSettingValue(key, v) {
  if (!v) return { error: "", warning: "" };
  if (key === "contact_email") {
    return { error: /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? "" : "Enter an email address like hello@example.com.", warning: "" };
  }
  if (key === "contact_phone") {
    const digits = v.replace(/\D/g, "");
    if (!/^[+\d\s().-]+$/.test(v)) return { error: "Use only digits, spaces, +, -, ( and ).", warning: "" };
    if (digits.length < 7 || digits.length > 15) return { error: "A phone number has 7 to 15 digits.", warning: "" };
    return { error: "", warning: "" };
  }
  if (key === "contact_whatsapp") {
    const u = parseHttpUrl(v);
    if (!u) return { error: "Enter a wa.me link or a phone number with its country code.", warning: "" };
    const ok = /(^|\.)wa\.me$|(^|\.)whatsapp\.com$/i.test(u.hostname);
    return { error: "", warning: ok ? "" : "This doesn't look like a WhatsApp link (wa.me/…)." };
  }
  const social = SOCIAL_PROFILE_BASES[key];
  if (social) {
    const u = parseHttpUrl(v);
    if (!u) return { error: `Enter a full link (https://…)${social.base ? " or an @handle" : ""}.`, warning: "" };
    const ok = u.hostname.toLowerCase().endsWith(social.host);
    return { error: "", warning: ok ? "" : `This doesn't look like a ${social.name} link.` };
  }
  return { error: "", warning: "" };
}

function setSettingsFieldMessage(input, { error, warning }) {
  const field = input.closest(".field");
  if (!field) return;
  let msg = field.querySelector(`.settings-field-msg[data-msg-for="${input.id}"]`);
  const text = error || warning;
  if (!text) {
    if (msg) msg.remove();
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
    field.classList.remove("has-error", "has-warning");
    return;
  }
  if (!msg) {
    msg = document.createElement("p");
    msg.className = "settings-field-msg";
    msg.dataset.msgFor = input.id;
    msg.id = `msg-${input.id}`;
    input.insertAdjacentElement("afterend", msg);
  }
  msg.textContent = text;
  msg.classList.toggle("is-error", !!error);
  field.classList.toggle("has-error", !!error);
  field.classList.toggle("has-warning", !error && !!warning);
  if (error) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  input.setAttribute("aria-describedby", msg.id);
}

/* Normalizes (when asked) and validates one field; returns true if valid. */
function checkSettingsField(key, { normalize } = {}) {
  const input = document.getElementById(`s-${key}`);
  if (!input) return true;
  if (normalize) {
    const normalized = normalizeSettingValue(key, input.value);
    if (normalized !== input.value) input.value = normalized;
  }
  const result = validateSettingValue(key, String(input.value).trim());
  setSettingsFieldMessage(input, result);
  return !result.error;
}

/* Validates the whole form; returns the first invalid input (or null). */
function validateSettingsForm() {
  let firstInvalid = null;
  SETTINGS_KEYS.forEach((key) => {
    const ok = checkSettingsField(key, { normalize: true });
    if (!ok && !firstInvalid) firstInvalid = document.getElementById(`s-${key}`);
  });
  return firstInvalid;
}

function setSettingsStatus(message, kind) {
  const el = document.getElementById("settingsFormStatus");
  el.textContent = message;
  el.className = "form-status" + (kind ? " " + kind : "");
}

/* Page words that were saved over the phone or email in the footer. */
const CONTACT_PAGE_KEYS = { contact_phone: "footer-contact-phone", contact_email: "footer-contact-email" };

async function showContactNotes() {
  await loadWebsiteEdits();
  Object.keys(CONTACT_PAGE_KEYS).forEach((key) => {
    const field = document.getElementById(`s-${key}`).closest(".field");
    field.querySelectorAll(".covering-note").forEach((el) => el.remove());
    field.insertAdjacentHTML("beforeend", coveringNoteHtml(coveringEdits(CONTACT_PAGE_KEYS[key])));
  });
}

/* Save stays off until a load has succeeded: saving from a form that failed
   to load would wipe the contact details on the live site. */
async function loadSettingsIntoForm() {
  const saveBtn = document.getElementById("saveSettingsBtn");
  // Coming back with unsaved edits: keep them rather than reload over them.
  if (settingsFormIsDirty()) return setSettingsStatus("You have unsaved changes.");
  saveBtn.disabled = true;
  setSettingsStatus("Loading...");
  // Anything typed while the request is in flight isn't overwritten.
  const valuesAtStart = {};
  SETTINGS_KEYS.forEach((key) => { valuesAtStart[key] = document.getElementById(`s-${key}`).value; });
  const { data, error } = await getSupabaseClient().from("site_settings").select("key,value").in("key", SETTINGS_KEYS);
  if (error) {
    return setSettingsStatus(`Couldn't load the contact details (${error.message}). Saving is off so blank fields can't overwrite the website. Reload the page to try again.`, "error");
  }
  const map = {};
  (data || []).forEach((row) => { map[row.key] = row.value; });
  const baseline = {};
  SETTINGS_KEYS.forEach((key) => {
    const input = document.getElementById(`s-${key}`);
    baseline[key] = map[key] != null ? String(map[key]) : "";
    if (input.value === valuesAtStart[key]) input.value = baseline[key];
  });
  settingsBaseline = baseline;
  document.querySelectorAll("#settingsForm .settings-field-msg").forEach((m) => m.remove());
  setSettingsStatus("");
  saveBtn.disabled = false;
  await showContactNotes();
}

async function handleSaveSettings(e) {
  e.preventDefault();
  const saveBtn = document.getElementById("saveSettingsBtn");
  if (!settingsBaseline || saveBtn.disabled) return;
  const firstInvalid = validateSettingsForm();
  if (firstInvalid) {
    setSettingsStatus("Fix the fields marked in red, then save.", "error");
    firstInvalid.focus();
    return;
  }
  const rows = SETTINGS_KEYS
    .map((key) => ({ key, value: document.getElementById(`s-${key}`).value }))
    .filter((row) => row.value !== settingsBaseline[row.key]);
  // A filled-in field replaces older page words, even if the field is unchanged.
  const covering = Object.keys(CONTACT_PAGE_KEYS)
    .filter((key) => document.getElementById(`s-${key}`).value)
    .reduce((all, key) => all.concat(coveringEdits(CONTACT_PAGE_KEYS[key])), []);
  if (!rows.length && !covering.length) return setSettingsStatus("Nothing has changed.");

  saveBtn.disabled = true;
  setSettingsStatus("Saving...");
  const { error } = rows.length ? await mustAffect(getSupabaseClient().from("site_settings").upsert(rows, { onConflict: "key" })) : {};
  const coverError = error ? null : await removeWebsiteEdits(covering);
  saveBtn.disabled = false;
  if (error) return setSettingsStatus("Couldn't save: " + error.message, "error");
  rows.forEach((row) => { settingsBaseline[row.key] = row.value; });
  await showContactNotes();
  if (coverError) return setSettingsStatus("Saved, but the older words on the page are still on top: " + coverError.message, "error");
  setSettingsStatus("Contact details saved.", "success");
}

registerAdminDirtyCheck(settingsFormIsDirty);

onAdminInit(() => {
  const form = document.getElementById("settingsForm");
  const keyOf = (el) => (el.id && el.id.startsWith("s-") ? el.id.slice(2) : "");
  form.addEventListener("submit", handleSaveSettings);
  // Errors clear as soon as the value becomes valid; the shorthand -> link
  // conversion happens when the field loses focus.
  form.addEventListener("input", (e) => {
    if (e.target.getAttribute("aria-invalid")) checkSettingsField(keyOf(e.target));
  });
  form.addEventListener("focusout", (e) => {
    if (settingsBaseline && SETTINGS_KEYS.includes(keyOf(e.target))) checkSettingsField(keyOf(e.target), { normalize: true });
  });
});
