/*
  Homepage reviews (the "What Customers Are Saying" carousel).

  Only real reviews are ever shown: the ones the owner has published on the
  admin Reviews tab (table `reviews`, supabase-migrations/110-reviews.sql),
  plus live Google reviews when the Google Places connection is configured
  (js/google-reviews.js). There are no built-in or placeholder reviews.

  The whole section (#reviews) starts hidden (class `reviews-pending`) and is
  only revealed once there is at least one real review to show. It stays
  hidden when the table doesn't exist yet, the fetch fails, there are no
  published reviews, or the owner set Settings > Reviews to "Hide".

  Markup, classes and the 6 second auto-advance are the same as the old
  carousel, so the look doesn't change.

  Exposes:
    initReviewCarousel(siteContentPromise)   called once from js/app.js
    window.SITE_REVIEWS                      the published reviews shown (for
                                             js/structured-data.js), set only
                                             when the section is visible
  and fires a "aura:reviews" event on document when SITE_REVIEWS is set.
*/
(function () {
  const COLUMNS = "id,author_name,author_detail,rating,body,source,source_url,event_type,photo_url,featured,sort_order,created_at,reviewed_on";
  const FETCH_LIMIT = 30;
  const BODY_MAX_CHARS = 300; // longer text is shortened so it fits the speech bubble
  const GOOGLE_TIMEOUT_MS = 6000;
  const AUTO_ADVANCE_MS = 6000;
  const SOURCE_LABELS = { google: "Google", instagram: "Instagram", rednote: "RedNote" };

  let items = [];
  let index = 0;
  let timer = null;

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function safeHttpUrl(url) {
    const raw = String(url || "").trim();
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
    } catch (e) { return null; }
  }

  function shorten(text) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    if (t.length <= BODY_MAX_CHARS) return t;
    const cut = t.slice(0, BODY_MAX_CHARS);
    const lastSpace = cut.lastIndexOf(" ");
    return (lastSpace > BODY_MAX_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:!?-]+$/, "") + "...";
  }

  /* ----- Loading ----- */
  async function loadPublished() {
    const client = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
    if (!client) return [];
    try {
      const { data, error } = await client
        .from("reviews")
        .select(COLUMNS)
        .eq("published", true)
        .order("featured", { ascending: false })
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: false })
        .limit(FETCH_LIMIT);
      if (error) throw error;
      return (data || []).filter((r) => r && String(r.body || "").trim() && String(r.author_name || "").trim());
    } catch (err) {
      // Table missing (migration not run yet), offline, blocked: show nothing.
      console.info("[Balloons by Tea] Reviews not available, hiding the reviews section.", err && err.message ? err.message : err);
      return [];
    }
  }

  /* Live Google reviews (second source). Never throws; [] when not configured. */
  async function loadGoogle() {
    if (typeof fetchGoogleReviews !== "function" || typeof isGooglePlacesConfigured !== "function" || !isGooglePlacesConfigured()) return [];
    try {
      const result = await Promise.race([
        fetchGoogleReviews(),
        new Promise((resolve) => setTimeout(() => resolve(null), GOOGLE_TIMEOUT_MS))
      ]);
      return (result || []).map((r) => ({
        author_name: r.name,
        // "Google review · 2 months ago" -> "2 months ago" (the source label is added when rendering)
        author_detail: String(r.tag || "").replace(/^Google review[^a-z0-9]*/i, ""),
        rating: r.rating,
        body: r.text,
        source: "google",
        source_url: null,
        event_type: "",
        photo_url: ""
      })).filter((r) => String(r.body || "").trim());
    } catch (err) {
      return [];
    }
  }

  /* ----- Rendering ----- */
  function tagHtml(r) {
    const parts = [];
    const detail = String(r.author_detail || "").trim();
    const event = String(r.event_type || "").trim();
    if (detail) parts.push(esc(detail));
    if (event && event.toLowerCase() !== detail.toLowerCase()) parts.push(esc(event));
    const rating = Number(r.rating);
    if (rating >= 1 && rating < 5) parts.push(`${rating} out of 5`);
    const label = SOURCE_LABELS[r.source];
    if (label) {
      const href = safeHttpUrl(r.source_url);
      parts.push(href
        ? `<a class="review-source" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : `<span class="review-source">${label}</span>`);
    }
    return parts.join(" &middot; ");
  }

  function renderReview(i) {
    const track = document.getElementById("reviewTrack");
    const r = items[i];
    if (!track || !r) return;
    const rating = Number(r.rating);
    const rated = rating >= 1 && rating <= 5 ? `<span class="visually-hidden"> rated ${rating} out of 5</span>` : "";
    const photo = safeHttpUrl(r.photo_url);
    const photoHtml = photo ? `<img class="review-photo" src="${esc(photo)}" alt="" width="24" height="24" loading="lazy" decoding="async"/>` : "";
    const tag = tagHtml(r);
    track.innerHTML = `
      <p class="review-text">"${esc(shorten(r.body))}"</p>
      <p class="review-author">${photoHtml}<span>${esc(r.author_name)}${rated}</span></p>
      ${tag ? `<p class="review-tag">${tag}</p>` : ""}
    `;
    document.querySelectorAll("#reviewDots .carousel-dot").forEach((dot, n) => {
      dot.classList.toggle("active", n === i);
      dot.setAttribute("aria-current", n === i ? "true" : "false");
    });
  }

  function goTo(i) {
    index = (i + items.length) % items.length;
    renderReview(index);
  }

  function restartTimer() {
    clearInterval(timer);
    timer = null;
    if (items.length < 2) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    timer = setInterval(() => goTo(index + 1), AUTO_ADVANCE_MS);
  }

  function showSection(list, hasGoogle) {
    items = list;
    index = 0;
    const section = document.getElementById("reviews");
    const dotsWrap = document.getElementById("reviewDots");
    const prev = document.getElementById("reviewPrev");
    const next = document.getElementById("reviewNext");
    const many = items.length > 1;

    dotsWrap.innerHTML = many ? items.map((_, n) => `<button type="button" class="carousel-dot" aria-label="Go to review ${n + 1}"></button>`).join("") : "";
    dotsWrap.hidden = !many;
    dotsWrap.querySelectorAll(".carousel-dot").forEach((dot, n) => {
      dot.addEventListener("click", () => { goTo(n); restartTimer(); });
    });
    if (prev) { prev.hidden = !many; prev.onclick = () => { goTo(index - 1); restartTimer(); }; }
    if (next) { next.hidden = !many; next.onclick = () => { goTo(index + 1); restartTimer(); }; }

    const attribution = document.getElementById("reviewsAttribution");
    if (attribution) {
      attribution.textContent = "Some reviews are from Google";
      attribution.hidden = !hasGoogle;
    }

    renderReview(0);
    restartTimer();
    section.classList.remove("reviews-pending");
  }

  function hideSection() {
    clearInterval(timer);
    timer = null;
    items = [];
    const section = document.getElementById("reviews");
    if (section) section.classList.add("reviews-pending");
    window.SITE_REVIEWS = [];
  }

  function announce(published) {
    window.SITE_REVIEWS = published;
    try { document.dispatchEvent(new CustomEvent("aura:reviews")); } catch (e) { /* old browser */ }
  }

  window.initReviewCarousel = async function initReviewCarousel(siteContentPromise) {
    const track = document.getElementById("reviewTrack");
    const section = document.getElementById("reviews");
    if (!track || !section) return;

    const [published, google] = await Promise.all([loadPublished(), loadGoogle()]);
    // Settings (reviews_show_section) arrive with the rest of the site content.
    try { if (siteContentPromise) await siteContentPromise; } catch (e) { /* default: auto */ }
    const mode = String((window.SITE_SETTINGS && window.SITE_SETTINGS.reviews_show_section) || "auto").trim().toLowerCase();

    const all = published.concat(google);
    if (mode === "hide" || !all.length) {
      hideSection();
      return;
    }
    showSection(all, google.length > 0);
    announce(published);
  };
})();
