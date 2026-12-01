(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // Fixed on purpose: the token must have write access to THIS repo to get in.
  // If the repo was transferred, GitHub redirects and verifyToken() switches to the new owner.
  const REPO = { owner: "VinPhong09", repo: "BearZenoGame", branch: "main" };
  let repoPath = `${REPO.owner}/${REPO.repo}`;
  const TOKEN_KEY = "bz-admin-token";
  const ADMOB_TAG = "f08c47fec0942fa0";
  const TOKEN_PERMISSION_HELP =
    'token đọc được repo nhưng chưa có quyền ghi. Mở <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">GitHub → Fine-grained tokens</a>, ' +
    "chọn token → <strong>Edit</strong>: Repository access phải gồm repo này, và Repository permissions → <strong>Contents: Read and write</strong> → Update. " +
    "Với repo của organization, thay đổi quyền có thể phải chờ owner duyệt lại.";
  const TOKEN_ACCESS_HELP =
    "token không thấy repo này. Nếu repo private thuộc organization, kiểm tra: " +
    "<ol><li><strong>Resource owner</strong> của token phải là organization, không phải tài khoản cá nhân " +
    '(<a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">tạo token mới</a> nếu đang chọn sai).</li>' +
    "<li><strong>Repository access</strong> phải gồm repo này.</li>" +
    "<li>Token không ở trạng thái <strong>Pending</strong>: owner duyệt tại Organization → Settings → Personal access tokens → Pending requests.</li>" +
    "<li>Tài khoản của bạn có quyền <strong>Write</strong> trở lên với repo.</li></ol>";

  const state = {
    data: { studio: {}, games: [] },
    policiesData: { siteUrl: "https://www.bearzenogames.com", policies: [] },
    ads: "",
    sha: {},
    pendingIcons: new Map(), // repo path -> dataURL, waiting to be uploaded
    iconPreview: new Map(), // repo path -> dataURL, so freshly uploaded icons show before the site redeploys
    deletedPolicies: new Set(), // old policy slugs to remove on publish
    dirty: new Set(), // "games" | "policies" | "ads"
    busy: false,
    editing: -1,
    editingPolicy: -1,
    dialogIcon: null,
  };

  // ---------- storage ----------
  const store = {
    get(area, k) { try { return area.getItem(k); } catch { return null; } },
    set(area, k, v) { try { area.setItem(k, v); } catch {} },
    del(area, k) { try { area.removeItem(k); } catch {} },
  };

  let token = "";

  const savedToken = () => store.get(localStorage, TOKEN_KEY) || store.get(sessionStorage, TOKEN_KEY) || "";
  function forgetToken() {
    store.del(localStorage, TOKEN_KEY);
    store.del(sessionStorage, TOKEN_KEY);
  }
  function saveToken(remember) {
    forgetToken();
    store.set(remember ? localStorage : sessionStorage, TOKEN_KEY, token);
  }

  // ---------- GitHub API ----------
  const b64enc = (str) => {
    let bin = "";
    new TextEncoder().encode(str).forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin);
  };
  const b64dec = (b64) =>
    new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
  const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

  async function gh(path, opts = {}) {
    const res = await fetch(`https://api.github.com/repos/${repoPath}${path}`, {
      ...opts,
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const err = new Error(body.message || res.statusText);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  async function getFile(p) {
    try {
      const j = await gh(`/contents/${encPath(p)}?ref=${REPO.branch}`);
      return { sha: j.sha, text: b64dec(j.content) };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  const putFile = (p, base64, message, sha) =>
    gh(`/contents/${encPath(p)}`, {
      method: "PUT",
      body: JSON.stringify({ message, content: base64, branch: REPO.branch, ...(sha ? { sha } : {}) }),
    });

  const deleteFile = (p, message, sha) =>
    gh(`/contents/${encPath(p)}`, {
      method: "DELETE",
      body: JSON.stringify({ message, sha, branch: REPO.branch }),
    });

  async function upsertTextFile(p, text, message) {
    const existing = await getFile(p);
    if (existing && existing.text === text) return false;
    await putFile(p, b64enc(text), message, existing && existing.sha);
    return true;
  }

  // ---------- Token check ----------
  const isRateLimit = (e) => e.status === 429 || (e.status === 403 && /rate limit/i.test(e.message));

  async function verifyToken() {
    repoPath = `${REPO.owner}/${REPO.repo}`;
    const repo = await gh("");
    // After a transfer the GET above was redirected. Use the new path from here on, because
    // redirects are not safe to rely on for writes (a 301 can turn a POST into a GET).
    if (repo.full_name) repoPath = repo.full_name;
    const denied = () => Object.assign(new Error("no write access"), { status: 403 });
    if (!repo.permissions || !repo.permissions.push) throw denied();
    // On a public repo any token can read, and `permissions` reflects the account, not the token.
    // Creating an unreferenced git blob (no commit) proves the token itself can write.
    try {
      await gh("/git/blobs", { method: "POST", body: JSON.stringify({ content: "admin token check", encoding: "utf-8" }) });
    } catch (e) {
      throw e.status === 404 ? denied() : e; // classic tokens without scope get 404 here
    }
  }

  async function fetchRemote() {
    const [json, ads, pol] = await Promise.all([
      getFile("games.json"),
      getFile("app-ads.txt"),
      getFile("policies.json"),
    ]);
    let parsed = null;
    if (json) {
      try { parsed = JSON.parse(json.text); } catch { throw new Error("games.json trên GitHub không phải JSON hợp lệ."); }
    }
    let parsedPolicies = null;
    if (pol) {
      try { parsedPolicies = JSON.parse(pol.text); } catch { throw new Error("policies.json trên GitHub không phải JSON hợp lệ."); }
    }
    return {
      parsed,
      parsedPolicies,
      ads: ads ? ads.text : "",
      sha: { json: json && json.sha, ads: ads && ads.sha, policies: pol && pol.sha },
    };
  }

  // Organization policies (SSO, forbidden or too long-lived tokens) are only explained in GitHub's own message.
  const githubSays = (e) =>
    e.message && e.message !== "no write access" ? `<br><small>GitHub: ${esc(e.message)}</small>` : "";

  const isOrgPolicy = (e) => e.status === 403 && /forbids access|SAML|SSO/i.test(e.message);

  function explain(e) {
    if (isRateLimit(e)) return "GitHub đang giới hạn số lần gọi. Hãy thử lại sau ít phút.";
    if (e.status === 401) return "Token không hợp lệ hoặc đã hết hạn.";
    if (isOrgPolicy(e)) return `Organization đang chặn token này theo chính sách của họ. Owner cần cho phép loại token này, hoặc tạo token đúng yêu cầu.${githubSays(e)}`;
    if (e.status === 403) return `Không được phép: ${TOKEN_PERMISSION_HELP}${githubSays(e)}`;
    if (e.status === 404) return `Không truy cập được: ${TOKEN_ACCESS_HELP}`;
    if (!e.status && e instanceof TypeError) return "Không kết nối được tới GitHub. Kiểm tra mạng rồi thử lại.";
    return esc(e.message);
  }

  // ---------- Gate ----------
  const gate = $("#gate");
  const gateInput = $("#gate-token");
  let app = null; // set once the admin UI is mounted

  function gateMessage(html, isError) {
    const el = $("#gate-msg");
    el.className = isError ? "gate-msg err" : "gate-msg";
    el.innerHTML = html;
    el.hidden = !html;
  }
  function gateBusy(on) {
    $("#gate-submit").disabled = gateInput.disabled = $("#gate-remember").disabled = on;
  }

  async function unlock(candidate, remember) {
    gateBusy(true);
    gateMessage("Đang xác nhận với GitHub…", false);
    token = candidate;
    try {
      await verifyToken();
      // When re-confirming an expired token mid-session, keep the unpublished edits.
      const remote = app ? null : await fetchRemote();
      saveToken(remember);
      gateInput.value = "";
      gateMessage("", false);
      if (!app) {
        document.body.append($("#app-template").content.cloneNode(true));
        app = mountApp();
        app.setData(remote);
      }
      $("#app").hidden = false;
      gate.hidden = true;
    } catch (e) {
      token = "";
      // Drop tokens GitHub rejected; keep them when it was only a network/rate-limit problem.
      if ([401, 403, 404].includes(e.status) && !isRateLimit(e)) forgetToken();
      gateMessage(explain(e), true);
    } finally {
      gateBusy(false);
      if (!gate.hidden) gateInput.focus();
    }
  }

  function relock(html) {
    token = "";
    forgetToken();
    $("#app").hidden = true;
    gate.hidden = false;
    gateMessage(html, true);
    gateInput.focus();
  }

  $("#gate-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = gateInput.value.trim();
    if (t) unlock(t, $("#gate-remember").checked);
  });

  // ---------- Admin UI (only runs after the token check passed) ----------
  function mountApp() {
  // ---------- UI helpers ----------
  function notify(msg, type = "info") {
    const n = $("#notice");
    n.className = `notice ${type === "info" ? "" : type}`;
    n.innerHTML = msg;
    n.hidden = !msg;
  }

  function renderStatus() {
    const s = $("#status");
    const btn = $("#publish");
    const n = state.dirty.size;
    if (state.busy) {
      s.textContent = "Đang xử lý…";
      s.className = "status";
    } else {
      s.textContent = n ? "Có thay đổi chưa publish" : `${repoPath} · ${REPO.branch}`;
      s.className = n ? "status dirty" : "status";
    }
    btn.disabled = state.busy || n === 0;
  }

  function markDirty(key) {
    state.dirty.add(key);
    renderStatus();
  }

  const hue = (str) => [...String(str)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 0);
  const initials = (name) =>
    String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

  function placeholder(g, extra = "") {
    return `<div class="ic ph ${extra}" style="--h:${hue(g.id || g.name)}" aria-hidden="true">${esc(initials(g.name))}</div>`;
  }
  function iconSrc(path) {
    if (!path) return null;
    return state.pendingIcons.get(path) || state.iconPreview.get(path) || `/${path}`;
  }
  function iconHtml(g) {
    const src = iconSrc(g.icon);
    if (!src) return placeholder(g);
    return `<img class="ic" src="${esc(src)}" alt="" data-ph="${esc(placeholder(g))}" />`;
  }
  function wireIconFallback(root) {
    $$("img[data-ph]", root).forEach((img) => (img.onerror = () => (img.outerHTML = img.dataset.ph)));
  }

  // ---------- Games tab ----------
  function renderGames() {
    const games = state.data.games;
    $("#games-count").textContent = `(${games.length})`;
    const list = $("#game-list");
    if (!games.length) {
      list.innerHTML = `<li class="empty-list">Chưa có game nào. Bấm "+ Thêm game" để bắt đầu.</li>`;
    } else {
      list.innerHTML = games
        .map((g, i) => `
          <li class="game-row">
            ${iconHtml(g)}
            <div class="info">
              <strong>${esc(g.name)}${g.featured ? '<span class="badge">Nổi bật</span>' : ""}</strong>
              <small>${esc(g.genre || "—")} · ${esc(g.id)}</small>
            </div>
            <div class="actions">
              <button data-act="up" data-i="${i}" title="Lên" aria-label="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
              <button data-act="down" data-i="${i}" title="Xuống" aria-label="Move down" ${i === games.length - 1 ? "disabled" : ""}>↓</button>
              <button data-act="edit" data-i="${i}">Sửa</button>
              <button data-act="del" data-i="${i}" class="danger">Xoá</button>
            </div>
          </li>`)
        .join("");
      wireIconFallback(list);
    }
    const genres = [...new Set(games.map((g) => g.genre).filter(Boolean))];
    $("#genres").innerHTML = genres.map((g) => `<option value="${esc(g)}">`).join("");
  }

  $("#game-list").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const i = +b.dataset.i;
    const games = state.data.games;
    if (b.dataset.act === "up" && i > 0) [games[i - 1], games[i]] = [games[i], games[i - 1]];
    else if (b.dataset.act === "down" && i < games.length - 1) [games[i + 1], games[i]] = [games[i], games[i + 1]];
    else if (b.dataset.act === "edit") return openDialog(i);
    else if (b.dataset.act === "del") {
      if (!confirm(`Xoá "${games[i].name}" khỏi danh sách? (Chỉ có hiệu lực sau khi Publish)`)) return;
      games.splice(i, 1);
    } else return;
    markDirty("games");
    renderGames();
  });

  // ---------- Game dialog ----------
  const dialog = $("#game-dialog");
  const form = $("#game-form");

  function parsePkg(v) {
    v = v.trim();
    try {
      const id = new URL(v).searchParams.get("id");
      if (id) return id;
    } catch {}
    return v;
  }
  const PKG_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

  function renderDialogIcon(g) {
    const box = $("#icon-preview");
    const src = state.dialogIcon || iconSrc(g.icon);
    box.className = "ic ic-lg";
    if (src) {
      box.style.removeProperty("--h");
      box.innerHTML = `<img src="${esc(src)}" alt="" />`;
      box.firstChild.onerror = () => renderDialogIcon({ ...g, icon: "" });
    } else {
      box.classList.add("ph");
      box.style.setProperty("--h", hue(g.id || g.name || "?"));
      box.textContent = initials(g.name || "?");
    }
  }

  function openDialog(i) {
    state.editing = i;
    state.dialogIcon = null;
    const g = i >= 0 ? state.data.games[i] : { id: "", name: "", genre: "", tagline: "", icon: "", featured: false };
    $("#dialog-title").textContent = i >= 0 ? "Sửa game" : "Thêm game";
    form.reset();
    form.id.value = g.id;
    form.name.value = g.name;
    form.genre.value = g.genre || "";
    form.tagline.value = g.tagline || "";
    form.featured.checked = !!g.featured;
    $("#form-error").hidden = true;
    renderDialogIcon(g);
    dialog.showModal();
  }

  function toPng512(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = c.height = 512;
        const s = Math.min(img.width, img.height);
        c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 512, 512);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/png"));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Không đọc được file ảnh")); };
      img.src = url;
    });
  }

  form.icon.addEventListener("change", async () => {
    const f = form.icon.files[0];
    if (!f) return;
    try {
      state.dialogIcon = await toPng512(f);
      renderDialogIcon({ name: form.name.value, id: form.id.value });
    } catch (e) {
      showFormError(e.message);
    }
  });
  form.name.addEventListener("input", () => {
    if (!state.dialogIcon && !(state.editing >= 0 && state.data.games[state.editing].icon))
      renderDialogIcon({ name: form.name.value, id: form.id.value });
  });

  function showFormError(msg) {
    const el = $("#form-error");
    el.textContent = msg;
    el.hidden = false;
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const games = state.data.games;
    const id = parsePkg(form.id.value);
    if (!PKG_RE.test(id)) return showFormError("Package name không hợp lệ (ví dụ: com.studio.mygame).");
    const dup = games.findIndex((g) => g.id === id);
    if (dup >= 0 && dup !== state.editing) return showFormError(`Package "${id}" đã có trong danh sách.`);

    const prev = state.editing >= 0 ? games[state.editing] : {};
    const g = {
      id,
      name: form.name.value.trim(),
      genre: form.genre.value.trim(),
      tagline: form.tagline.value.trim(),
      icon: prev.icon || "",
    };
    if (state.dialogIcon) {
      // Unique filename so browsers/CDN never serve a stale cached icon.
      g.icon = `assets/games/${id}-${Date.now().toString(36)}.png`;
      state.pendingIcons.set(g.icon, state.dialogIcon);
    }
    if (form.featured.checked) {
      games.forEach((x) => delete x.featured);
      g.featured = true;
    }

    if (state.editing >= 0) games[state.editing] = g;
    else games.push(g);
    if (state.dialogIcon && state.policiesData.policies.some((p) => p.gameId === g.id)) {
      markDirty("policies");
    }
    dialog.close();
    markDirty("games");
    renderGames();
    renderPolicies();
  });

  $("#cancel-dialog").addEventListener("click", () => dialog.close());
  $("#add-game").addEventListener("click", () => openDialog(-1));

  // ---------- Policies tab ----------
  const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const policyDialog = $("#policy-dialog");
  const policyForm = $("#policy-form");
  const policySelect = $("#policy-game-select");
  const policyMd = $("#policy-markdown");
  const policyPreview = $("#policy-preview");
  let mdMode = "edit";

  function policyFullUrl(slug) {
    const base = (state.policiesData.siteUrl || "https://www.bearzenogames.com").replace(/\/+$/, "");
    return `${base}/privacy/${slug || "..."}/`;
  }

  function findGameById(id) {
    return state.data.games.find((g) => g.id === id);
  }

  function renderPolicies() {
    const policies = state.policiesData.policies;
    $("#policies-count").textContent = `(${policies.length})`;
    const list = $("#policy-list");
    if (!policies.length) {
      list.innerHTML = `<li class="empty-list">Chưa có Privacy Policy nào. Bấm "+ Thêm policy" để bắt đầu.</li>`;
      return;
    }
    list.innerHTML = policies
      .map((p, i) => {
        const g = findGameById(p.gameId);
        const iconObj = { id: p.gameId || p.slug, name: p.title, icon: g ? g.icon : "" };
        const modeBadge = p.hasCloudAccount
          ? '<span class="badge">Cloud Account</span>'
          : '<span class="badge badge-soft">Local Only</span>';
        return `
          <li class="game-row">
            ${iconHtml(iconObj)}
            <div class="info">
              <strong>${esc(p.title)}${modeBadge}</strong>
              <small>/privacy/${esc(p.slug)}/ · ${esc(p.lastUpdated || "—")}${p.gameId ? ` · ${esc(p.gameId)}` : ""}</small>
            </div>
            <div class="actions">
              <button data-pact="up" data-i="${i}" title="Lên" aria-label="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
              <button data-pact="down" data-i="${i}" title="Xuống" aria-label="Move down" ${i === policies.length - 1 ? "disabled" : ""}>↓</button>
              <button data-pact="copy" data-i="${i}" title="Copy link Google Play">Copy link</button>
              <button data-pact="edit" data-i="${i}">Sửa</button>
              <button data-pact="del" data-i="${i}" class="danger">Xoá</button>
            </div>
          </li>`;
      })
      .join("");
    wireIconFallback(list);
  }

  $("#policy-list").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-pact]");
    if (!b) return;
    const i = +b.dataset.i;
    const policies = state.policiesData.policies;
    const act = b.dataset.pact;
    if (act === "up" && i > 0) [policies[i - 1], policies[i]] = [policies[i], policies[i - 1]];
    else if (act === "down" && i < policies.length - 1) [policies[i + 1], policies[i]] = [policies[i], policies[i + 1]];
    else if (act === "copy") {
      const url = policyFullUrl(policies[i].slug);
      try {
        await navigator.clipboard.writeText(url);
        const prev = b.textContent;
        b.textContent = "Đã copy!";
        setTimeout(() => (b.textContent = prev), 1400);
      } catch {
        prompt("Copy URL Privacy Policy:", url);
      }
      return;
    } else if (act === "edit") return openPolicyDialog(i);
    else if (act === "del") {
      if (!confirm(`Xoá policy của "${policies[i].title}"? (Trang /privacy/${policies[i].slug}/ sẽ bị xoá sau khi Publish)`)) return;
      state.deletedPolicies.add(policies[i].slug);
      policies.splice(i, 1);
    } else return;
    markDirty("policies");
    renderPolicies();
  });

  function showPolicyError(msg) {
    const el = $("#policy-form-error");
    el.textContent = msg;
    el.hidden = !msg;
  }

  function updateSlugPreview() {
    const slug = policyForm.slug.value.trim();
    $("#policy-url-preview").textContent = policyFullUrl(slug);
  }

  function setMdMode(mode) {
    mdMode = mode;
    $$("[data-md-mode]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.mdMode === mode)));
    policyMd.hidden = mode !== "edit";
    policyPreview.hidden = mode !== "preview";
    if (mode === "preview") {
      const { sectionsHtml, tocItems } = window.PolicyGen.parseMarkdown(policyMd.value);
      const tocList = tocItems.length
        ? `<div class="policy-preview-toc"><strong>Mục lục tự động (${tocItems.length} mục):</strong>${tocItems.map((t) => esc(t.text)).join(" · ")}</div>`
        : "";
      policyPreview.innerHTML = tocList + (sectionsHtml || '<p class="muted">Chưa có nội dung Markdown.</p>');
    }
  }

  function populateGameSelect(selectedId) {
    const opts = ['<option value="">— Chọn game để tự điền thông tin —</option>'];
    for (const g of state.data.games) {
      opts.push(`<option value="${esc(g.id)}"${g.id === selectedId ? " selected" : ""}>${esc(g.name)} (${esc(g.id)})</option>`);
    }
    policySelect.innerHTML = opts.join("");
  }

  function openPolicyDialog(i) {
    state.editingPolicy = i;
    const today = window.PolicyGen.formatToday();
    const defaultEmail = (state.data.studio.email || "softbears.game@gmail.com").toLowerCase();
    const p = i >= 0
      ? state.policiesData.policies[i]
      : {
          slug: "",
          gameId: "",
          title: "",
          lead: "",
          summary: "",
          tags: [],
          effectiveDate: today,
          lastUpdated: today,
          contactEmail: defaultEmail,
          hasCloudAccount: false,
          markdown: "",
        };
    $("#policy-dialog-title").textContent = i >= 0 ? `Sửa Policy: ${p.title}` : "Thêm Privacy Policy mới";
    policyForm.reset();
    populateGameSelect(p.gameId || "");
    policyForm.gameId.value = p.gameId || "";
    policyForm.title.value = p.title || "";
    policyForm.slug.value = p.slug || "";
    policyForm.effectiveDate.value = p.effectiveDate || "";
    policyForm.lastUpdated.value = p.lastUpdated || "";
    policyForm.contactEmail.value = p.contactEmail || defaultEmail;
    policyForm.tags.value = Array.isArray(p.tags) ? p.tags.join(", ") : "";
    policyForm.hasCloudAccount.checked = !!p.hasCloudAccount;
    policyForm.summary.value = p.summary || "";
    policyForm.markdown.value = p.markdown || "";
    showPolicyError("");
    updateSlugPreview();
    setMdMode("edit");
    policyDialog.showModal();
  }

  policySelect.addEventListener("change", () => {
    const g = findGameById(policySelect.value);
    if (!g) return;
    policyForm.gameId.value = g.id;
    if (!policyForm.title.value.trim() || state.editingPolicy < 0) policyForm.title.value = g.name;
    if (!policyForm.slug.value.trim()) {
      const shortSlug = window.PolicyGen.slugify(g.name);
      policyForm.slug.value = shortSlug;
      updateSlugPreview();
    }
  });

  policyForm.slug.addEventListener("input", updateSlugPreview);
  policyForm.title.addEventListener("input", () => {
    if (state.editingPolicy < 0 && !policyForm.slug.dataset.manual) {
      policyForm.slug.value = window.PolicyGen.slugify(policyForm.title.value);
      updateSlugPreview();
    }
  });
  policyForm.slug.addEventListener("keydown", () => { policyForm.slug.dataset.manual = "1"; });

  $("#policy-today").addEventListener("click", () => {
    const today = window.PolicyGen.formatToday();
    policyForm.lastUpdated.value = today;
    if (!policyForm.effectiveDate.value.trim()) policyForm.effectiveDate.value = today;
  });

  $$("[data-md-mode]").forEach((btn) =>
    btn.addEventListener("click", () => setMdMode(btn.dataset.mdMode))
  );

  function applyTemplate(kind) {
    if (policyMd.value.trim() && !confirm("Thay thế nội dung Markdown hiện tại bằng mẫu này?")) return;
    policyMd.value = window.PolicyGen.buildTemplate(kind, {
      studioName: state.data.studio.name || "BearZeno Games",
      title: policyForm.title.value.trim() || "Game Name",
      gameId: policyForm.gameId.value.trim() || "com.BearZenoGames.NewGame",
      email: policyForm.contactEmail.value.trim() || (state.data.studio.email || "softbears.game@gmail.com").toLowerCase(),
    });
    if (kind === "cloud") {
      policyForm.hasCloudAccount.checked = true;
      if (!policyForm.tags.value.trim()) policyForm.tags.value = "Unity Auth, Unity Cloud Save, AdMob";
    } else {
      policyForm.hasCloudAccount.checked = false;
      if (!policyForm.tags.value.trim()) policyForm.tags.value = "No Account, Local Save, AdMob & UMP, GameAnalytics";
    }
    setMdMode("edit");
  }
  $("#tpl-local").addEventListener("click", () => applyTemplate("local"));
  $("#tpl-cloud").addEventListener("click", () => applyTemplate("cloud"));

  $("#policy-import-md").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const info = window.PolicyGen.parseImportedMarkdown(text);
      if (info.title && !policyForm.title.value.trim()) policyForm.title.value = info.title;
      if (info.gameId && !policyForm.gameId.value.trim()) {
        policyForm.gameId.value = info.gameId;
        populateGameSelect(info.gameId);
      }
      if (!policyForm.slug.value.trim() && (policyForm.title.value.trim() || info.title)) {
        policyForm.slug.value = window.PolicyGen.slugify(policyForm.title.value.trim() || info.title);
        updateSlugPreview();
      }
      if (info.effectiveDate) policyForm.effectiveDate.value = info.effectiveDate;
      if (info.lastUpdated) policyForm.lastUpdated.value = info.lastUpdated;
      if (info.contactEmail) policyForm.contactEmail.value = info.contactEmail;
      policyMd.value = info.markdown;
      setMdMode("edit");
    } catch (err) {
      showPolicyError("Không đọc được file Markdown: " + err.message);
    } finally {
      e.target.value = "";
    }
  });

  policyForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const policies = state.policiesData.policies;
    const slug = policyForm.slug.value.trim().toLowerCase();
    const title = policyForm.title.value.trim();
    const gameId = parsePkg(policyForm.gameId.value);
    const markdown = policyForm.markdown.value.trim();

    if (!title) return showPolicyError("Tên hiển thị không được để trống.");
    if (!SLUG_RE.test(slug)) return showPolicyError("Slug chỉ được gồm chữ thường, số và dấu gạch ngang (ví dụ: rope-rescue).");
    if (gameId && !PKG_RE.test(gameId)) return showPolicyError("Package ID không hợp lệ (ví dụ: com.BearZenoGames.NewGame).");
    if (!markdown) return showPolicyError("Nội dung Markdown không được để trống.");

    const dup = policies.findIndex((p) => p.slug === slug);
    if (dup >= 0 && dup !== state.editingPolicy) return showPolicyError(`Slug "${slug}" đã được dùng cho game khác.`);

    const prev = state.editingPolicy >= 0 ? policies[state.editingPolicy] : null;
    if (prev && prev.slug !== slug) state.deletedPolicies.add(prev.slug);
    state.deletedPolicies.delete(slug);

    const tags = policyForm.tags.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const summary = policyForm.summary.value.trim();
    const studioName = state.data.studio.name || "BearZeno Games";

    const entry = {
      slug,
      gameId,
      title,
      lead: (prev && prev.title === title && prev.lead) || `How ${studioName} handles information when you play ${title}.`,
      summary,
      tags,
      effectiveDate: policyForm.effectiveDate.value.trim(),
      lastUpdated: policyForm.lastUpdated.value.trim() || window.PolicyGen.formatToday(),
      contactEmail: policyForm.contactEmail.value.trim(),
      hasCloudAccount: policyForm.hasCloudAccount.checked,
      markdown,
    };

    if (state.editingPolicy >= 0) policies[state.editingPolicy] = entry;
    else policies.push(entry);

    delete policyForm.slug.dataset.manual;
    policyDialog.close();
    markDirty("policies");
    renderPolicies();
  });

  $("#cancel-policy-dialog").addEventListener("click", () => {
    delete policyForm.slug.dataset.manual;
    policyDialog.close();
  });
  $("#add-policy").addEventListener("click", () => {
    delete policyForm.slug.dataset.manual;
    openPolicyDialog(-1);
  });

  // ---------- Studio tab ----------
  const studioForm = $("#studio-form");
  function renderStudio() {
    const s = state.data.studio;
    for (const el of studioForm.elements) if (el.name) el.value = s[el.name] || "";
  }
  studioForm.addEventListener("input", (e) => {
    if (!e.target.name) return;
    state.data.studio[e.target.name] = e.target.value.trim();
    markDirty("games");
    if ((e.target.name === "name" || e.target.name === "email") && state.policiesData.policies.length) {
      markDirty("policies");
    }
  });
  studioForm.addEventListener("submit", (e) => e.preventDefault());

  // ---------- app-ads.txt tab ----------
  const adsText = $("#ads-text");
  function checkAds() {
    const lines = state.ads.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    const out = [];
    const records = lines.filter((l) => !/^[a-z]+=/i.test(l)); // skip variables like contact=
    const bad = records.filter((l) => l.split(",").length < 3);
    const admob = records.filter((l) => /^google\.com\s*,/i.test(l));
    if (!records.length) out.push(["bad", "File chưa có dòng nào."]);
    bad.forEach((l) => out.push(["bad", `Sai định dạng (cần ít nhất 3 phần cách nhau bởi dấu phẩy): ${l}`]));
    if (/pub-0{16}/.test(state.ads)) out.push(["bad", "Vẫn còn publisher ID mẫu pub-0000000000000000 — thay bằng ID AdMob thật."]);
    admob.forEach((l) => {
      const parts = l.split(",").map((p) => p.trim());
      if (!/^pub-\d{16}$/.test(parts[1])) out.push(["bad", `Publisher ID không đúng dạng pub-XXXXXXXXXXXXXXXX: ${parts[1]}`]);
      if (parts[3] && parts[3] !== ADMOB_TAG) out.push(["bad", `ID TAG của Google phải là ${ADMOB_TAG}.`]);
    });
    if (!out.length) out.push(["good", `✓ ${records.length} dòng hợp lệ.`]);
    $("#ads-check").innerHTML = out.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join("");
  }
  adsText.addEventListener("input", () => {
    state.ads = adsText.value;
    markDirty("ads");
    checkAds();
  });

  // ---------- Tabs ----------
  $(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    $$(".tabs button").forEach((x) => x.setAttribute("aria-selected", x === b));
    $$("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
  });

  // ---------- Load ----------
  function setData({ parsed: json, parsedPolicies, ads, sha }) {
    state.sha = sha;
    state.data = {
      studio: { ...(json && json.studio) },
      games: Array.isArray(json && json.games) ? json.games : [],
    };
    state.policiesData = {
      siteUrl: (parsedPolicies && parsedPolicies.siteUrl) || "https://www.bearzenogames.com",
      policies: Array.isArray(parsedPolicies && parsedPolicies.policies) ? parsedPolicies.policies : [],
    };
    state.ads = ads || "";
    state.pendingIcons.clear();
    state.deletedPolicies.clear();
    state.dirty.clear();
    adsText.value = state.ads;
    renderGames();
    renderPolicies();
    renderStudio();
    checkAds();
    renderStatus();
  }

  // ---------- Logout ----------
  $("#logout").addEventListener("click", () => {
    if (state.busy) return;
    if (state.dirty.size && !confirm("Có thay đổi chưa publish sẽ bị mất. Vẫn đăng xuất?")) return;
    state.dirty.clear(); // skip the beforeunload prompt, already confirmed
    forgetToken();
    location.reload();
  });

  // ---------- Publish ----------
  $("#publish").addEventListener("click", async () => {
    if (state.busy || !state.dirty.size) return;
    state.busy = true;
    renderStatus();
    notify("Đang publish lên GitHub…");
    try {
      if (state.dirty.has("games")) {
        const used = new Set(state.data.games.map((g) => g.icon));
        for (const [path, dataUrl] of state.pendingIcons) {
          if (used.has(path)) {
            await putFile(path, dataUrl.split(",")[1], `Admin: upload icon ${path.split("/").pop()}`);
            state.iconPreview.set(path, dataUrl);
          }
          state.pendingIcons.delete(path);
        }
        const body = JSON.stringify(state.data, null, 2) + "\n";
        const r = await putFile("games.json", b64enc(body), "Admin: update games", state.sha.json);
        state.sha.json = r.content.sha;
        state.dirty.delete("games");
      }
      if (state.dirty.has("policies")) {
        const policies = state.policiesData.policies;
        const body = JSON.stringify(state.policiesData, null, 2) + "\n";
        const r = await putFile("policies.json", b64enc(body), "Admin: update policies.json", state.sha.policies);
        state.sha.policies = r.content.sha;

        // Generate/update each game's static HTML policy page (skips unchanged files)
        for (const p of policies) {
          const html = window.PolicyGen.renderPolicyPage(p, policies, state.data.studio, state.data.games);
          await upsertTextFile(`privacy/${p.slug}/index.html`, html, `Admin: update privacy policy (${p.slug})`);
        }

        // Remove static HTML pages for deleted or renamed policy slugs
        const activeSlugs = new Set(policies.map((p) => p.slug));
        for (const oldSlug of [...state.deletedPolicies]) {
          if (!activeSlugs.has(oldSlug)) {
            const oldPath = `privacy/${oldSlug}/index.html`;
            const existing = await getFile(oldPath);
            if (existing) await deleteFile(oldPath, `Admin: remove privacy policy (${oldSlug})`, existing.sha);
          }
          state.deletedPolicies.delete(oldSlug);
        }

        // Regenerate studio Privacy Policy hub page
        const hubHtml = window.PolicyGen.renderPolicyHub(policies, state.data.studio, state.data.games);
        await upsertTextFile("privacy-policy.html", hubHtml, "Admin: update privacy-policy.html hub");

        state.dirty.delete("policies");
      }
      if (state.dirty.has("ads")) {
        const text = state.ads.endsWith("\n") ? state.ads : state.ads + "\n";
        const r = await putFile("app-ads.txt", b64enc(text), "Admin: update app-ads.txt", state.sha.ads);
        state.sha.ads = r.content.sha;
        state.dirty.delete("ads");
      }
      notify("✓ Đã publish! Vercel sẽ tự deploy lại, thường mất khoảng 1 phút để trang cập nhật.", "ok");
    } catch (e) {
      const msg = e.status === 409 || e.status === 422
        ? esc("File trên GitHub đã bị thay đổi ở nơi khác. Hãy tải lại trang để lấy bản mới nhất rồi sửa lại.")
        : e.status === 403 && !isRateLimit(e) && !isOrgPolicy(e) ? `${TOKEN_PERMISSION_HELP}${githubSays(e)} Sửa xong quay lại bấm <strong>Publish</strong> lần nữa — không cần tải lại trang.`
        : explain(e);
      notify(`Publish thất bại: ${msg}`, "err");
      if (e.status === 401) relock("Token đã hết hạn hoặc bị thu hồi. Xác nhận lại để tiếp tục — các thay đổi chưa publish vẫn được giữ.");
    } finally {
      state.busy = false;
      renderStatus();
      renderGames();
      renderPolicies();
    }
  });

  window.addEventListener("beforeunload", (e) => {
    if (state.dirty.size) { e.preventDefault(); e.returnValue = ""; }
  });

  return { setData };
  }

  // ---------- Init ----------
  const remembered = savedToken();
  if (remembered) unlock(remembered, !!store.get(localStorage, TOKEN_KEY));
})();
