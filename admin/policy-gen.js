((root) => {
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);

  function slugify(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/^\s*(?:\d+|[a-z])\.\s+/i, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section";
  }

  function formatToday() {
    return new Date().toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }

  function safeUrl(url) {
    const u = String(url || "").trim();
    if (/^(https?:\/\/|mailto:|\/|#)/i.test(u)) return u;
    return "";
  }

  function inlineMd(text) {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000${idx}\u0000`;
    };

    // 1. Escape raw HTML first
    let s = esc(text);

    // 2. Inline code spans
    s = s.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));

    // 3. Markdown links [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawHref) => {
      const href = safeUrl(rawHref.replace(/&amp;/g, "&"));
      if (!href) return label;
      const ext = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener"' : "";
      return stash(`<a href="${esc(href)}"${ext}>${label}</a>`);
    });

    // 4. Bold (**text**) and italic (*text*)
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

    // 5. Bare URLs
    s = s.replace(/(https?:\/\/[^\s<]+)/g, (match) => {
      let url = match;
      let trail = "";
      while (/[.,;:!?)}\]]$/.test(url)) {
        trail = url.slice(-1) + trail;
        url = url.slice(0, -1);
      }
      const cleanHref = url.replace(/&amp;/g, "&");
      const label = url.replace(/^https?:\/\//i, "");
      return stash(`<a href="${esc(cleanHref)}" target="_blank" rel="noopener">${label}</a>`) + trail;
    });

    // 6. Bare emails
    s = s.replace(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g, (email) =>
      stash(`<a href="mailto:${email}">${email}</a>`)
    );

    // 7. Restore stashed HTML tokens (loop handles nested tokens like bold inside link)
    for (let pass = 0; pass < 3 && s.includes("\u0000"); pass++) {
      s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
    }
    return s;
  }

  function pickHeadingId(title, used) {
    let base = "";
    if (/request account or data deletion|delete account/i.test(title)) base = "delete-data";
    else if (/data retention\s*(&|and)\s*deletion|storage,\s*retention/i.test(title)) base = "retention";
    else if (/contact/i.test(title)) base = "contact";
    else base = slugify(title);

    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    return id;
  }

  function parseMarkdown(md) {
    const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
    const sections = [];
    const tocItems = [];
    const usedIds = new Set(["intro"]);

    let current = { id: "intro", heading: null, blocks: [] };
    let para = [];
    let list = null; // { type: "ul" | "ol", items: [] }

    const flushPara = () => {
      if (!para.length) return;
      current.blocks.push(`<p>${inlineMd(para.join(" "))}</p>`);
      para = [];
    };
    const flushList = () => {
      if (!list) return;
      const items = list.items.map((it) => `          <li>${inlineMd(it)}</li>`).join("\n");
      current.blocks.push(`<${list.type}>\n${items}\n        </${list.type}>`);
      list = null;
    };
    const pushSection = () => {
      flushPara();
      flushList();
      if (current.heading || current.blocks.length) sections.push(current);
    };

    for (const raw of lines) {
      const line = raw.trim();

      if (!line) {
        flushPara();
        flushList();
        continue;
      }
      if (/^---+$|^\*\*\*+$|^___+$/.test(line)) {
        flushPara();
        flushList();
        continue;
      }

      const h2 = line.match(/^##\s+(.+)$/);
      if (h2) {
        pushSection();
        const heading = h2[1].trim();
        const id = pickHeadingId(heading, usedIds);
        tocItems.push({ level: 2, id, text: heading });
        current = { id, heading, blocks: [] };
        continue;
      }

      const h3 = line.match(/^###\s+(.+)$/);
      if (h3) {
        flushPara();
        flushList();
        const heading = h3[1].trim();
        const id = pickHeadingId(heading, usedIds);
        tocItems.push({ level: 3, id, text: heading });
        current.blocks.push(`<h3 id="${esc(id)}">${inlineMd(heading)}</h3>`);
        continue;
      }

      // Skip accidental top-level # title inside body
      if (/^#\s+/.test(line)) {
        flushPara();
        flushList();
        continue;
      }

      const ul = line.match(/^[-*+]\s+(.+)$/);
      if (ul) {
        flushPara();
        if (!list || list.type !== "ul") {
          flushList();
          list = { type: "ul", items: [] };
        }
        list.items.push(ul[1].trim());
        continue;
      }

      const ol = line.match(/^\d+\.\s+(.+)$/);
      if (ol) {
        flushPara();
        if (!list || list.type !== "ol") {
          flushList();
          list = { type: "ol", items: [] };
        }
        list.items.push(ol[1].trim());
        continue;
      }

      flushList();
      para.push(line);
    }
    pushSection();

    const sectionsHtml = sections
      .map((sec) => {
        const parts = [];
        if (sec.heading) parts.push(`        <h2>${inlineMd(sec.heading)}</h2>`);
        for (const b of sec.blocks) parts.push(`        ${b}`);
        return `      <section id="${esc(sec.id)}">\n${parts.join("\n")}\n      </section>`;
      })
      .join("\n\n");

    return { sectionsHtml, tocItems };
  }

  function parseImportedMarkdown(rawText) {
    const lines = String(rawText || "").replace(/\r\n?/g, "\n").split("\n");
    const result = {
      title: "",
      effectiveDate: "",
      lastUpdated: "",
      gameId: "",
      contactEmail: "",
      markdown: "",
    };

    const pkgMatch = rawText.match(/`([a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+)`/);
    if (pkgMatch) result.gameId = pkgMatch[1];

    const emailMatch = rawText.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
    if (emailMatch) result.contactEmail = emailMatch[1];

    const bodyLines = [];
    let inHeader = true;
    for (const line of lines) {
      const t = line.trim();
      if (inHeader) {
        if (!t) continue;
        const h1 = t.match(/^#\s+(?:Privacy Policy(?:\s+for\s+)?)?(.+)$/i);
        if (h1 && !result.title) {
          result.title = h1[1].trim();
          continue;
        }
        const eff = t.match(/^\*\*Effective Date:\*\*\s*(.+)$/i);
        if (eff) {
          result.effectiveDate = eff[1].trim();
          continue;
        }
        const upd = t.match(/^\*\*Last Updated:\*\*\s*(.+)$/i);
        if (upd) {
          result.lastUpdated = upd[1].trim();
          continue;
        }
        inHeader = false;
      }
      bodyLines.push(line);
    }

    result.markdown = bodyLines.join("\n").trim();
    return result;
  }

  function findGameIcon(gameId, games) {
    const g = (games || []).find((x) => x.id === gameId);
    if (!g || !g.icon) return "";
    return g.icon.startsWith("/") ? g.icon : "/" + g.icon;
  }

  function renderPolicyPage(policy, allPolicies, studio, games) {
    const studioName = (studio && studio.name) || "BearZeno Games";
    const year = new Date().getFullYear();
    const icon = findGameIcon(policy.gameId, games);
    const { sectionsHtml, tocItems } = parseMarkdown(policy.markdown);
    const hasContact = tocItems.some((t) => t.id === "contact");

    const tocHtml = tocItems
      .map((it) => {
        const cls = it.level === 3 ? ' class="sub"' : "";
        return `        <li${cls}><a href="#${esc(it.id)}">${esc(it.text)}</a></li>`;
      })
      .join("\n");

    const switcherHtml = (allPolicies || [])
      .map((p) => {
        const cur = p.slug === policy.slug ? ' aria-current="page"' : "";
        return `          <li><a href="/privacy/${esc(p.slug)}/"${cur}>${esc(p.title)}</a></li>`;
      })
      .join("\n");

    const metaParts = [];
    if (policy.gameId) metaParts.push(`<span>Package ID: <code>${esc(policy.gameId)}</code></span>`);
    if (policy.effectiveDate) metaParts.push(`<span>Effective Date: ${esc(policy.effectiveDate)}</span>`);
    if (policy.lastUpdated) metaParts.push(`<span>Last Updated: ${esc(policy.lastUpdated)}</span>`);

    const iconTag = icon
      ? `\n      <img class="policy-app-icon" src="${esc(icon)}" alt="${esc(policy.title)} icon" width="64" height="64" />`
      : "";

    const leadText =
      policy.lead ||
      `How ${studioName} handles information when you play ${policy.title}.`;

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policy – ${esc(policy.title)} | ${esc(studioName)}</title>
  <meta name="description" content="${esc(`Privacy Policy for ${policy.title}${policy.gameId ? ` (${policy.gameId})` : ""} by ${studioName}.`)}" />
  <link rel="icon" href="/assets/logo.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Baloo+2:wght@600;800&family=Nunito:wght@400;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/styles.css" />
  <link rel="stylesheet" href="/policy.css" />
</head>
<body>
  <header class="nav">
    <div class="wrap nav-inner">
      <a href="/" class="brand"><img src="/assets/logo.svg" alt="" width="36" height="36" /><span>${esc(studioName)}</span></a>
      <nav class="nav-links">
        <a href="/#games">Games</a>
        <a href="/privacy-policy.html">All Policies</a>
        <a href="${hasContact ? "#contact" : "/privacy-policy.html#contact"}">Contact</a>
      </nav>
    </div>
  </header>

  <div class="wrap policy-hero">
    <a class="breadcrumb" href="/privacy-policy.html">← All Privacy Policies</a>
    <p class="eyebrow">Game Privacy Policy</p>
    <div class="policy-app-head">${iconTag}
      <h1>${esc(policy.title)}</h1>
    </div>
    <p class="lead">${esc(leadText)}</p>
    <div class="policy-meta">
      ${metaParts.join("\n      ")}
    </div>
  </div>

  <div class="wrap policy-layout">
    <nav class="toc" aria-label="On this page">
      <strong>On this page</strong>
      <ol>
${tocHtml}
      </ol>

      <div class="toc-switcher">
        <strong>Other policies</strong>
        <ol>
${switcherHtml}
          <li><a href="/privacy-policy.html">All Policies &amp; Website</a></li>
        </ol>
      </div>
    </nav>

    <main class="policy">
${sectionsHtml}
    </main>
  </div>

  <footer class="footer">
    <div class="wrap footer-inner">
      <p>© ${year} ${esc(studioName)}</p>
      <nav>
        <a href="/">Home</a>
        <a href="/privacy-policy.html">All Privacy Policies</a>
      </nav>
    </div>
  </footer>
</body>
</html>
`;
  }

  function renderPolicyHub(allPolicies, studio, games) {
    const studioName = (studio && studio.name) || "BearZeno Games";
    const studioEmail = (studio && studio.email) ? studio.email.toLowerCase() : "softbears.game@gmail.com";
    const year = new Date().getFullYear();
    const list = allPolicies || [];
    const latestDate =
      list.map((p) => p.lastUpdated).find(Boolean) || formatToday();

    const tocGames = list
      .map((p) => `        <li class="sub"><a href="#${esc(p.slug)}">${esc(p.title)}</a></li>`)
      .join("\n");

    const cardsHtml = list
      .map((p) => {
        const icon = findGameIcon(p.gameId, games);
        const iconTag = icon
          ? `<img src="${esc(icon)}" alt="${esc(p.title)} icon" width="56" height="56" />`
          : "";
        const tagsHtml = (p.tags || [])
          .filter(Boolean)
          .map((t) => `<span class="policy-tag">${esc(t)}</span>`)
          .join("\n              ");
        const delLink = p.hasCloudAccount
          ? `\n              <a href="/privacy/${esc(p.slug)}/#delete-data">Data deletion</a>`
          : "";
        return `          <article class="policy-game-card" id="${esc(p.slug)}">
            <div class="policy-game-top">
              ${iconTag}
              <div>
                <h3>${esc(p.title)}</h3>
                ${p.gameId ? `<div class="policy-game-pkg"><code>${esc(p.gameId)}</code></div>` : ""}
              </div>
            </div>
            ${tagsHtml ? `<div class="policy-game-tags">\n              ${tagsHtml}\n            </div>` : ""}
            <p class="policy-game-desc">${esc(p.summary || p.lead || "")}</p>
            <div class="policy-game-actions">
              <a class="btn btn-primary" href="/privacy/${esc(p.slug)}/">Read Privacy Policy →</a>${delLink}
            </div>
          </article>`;
      })
      .join("\n\n");

    const localGames = list.filter((p) => !p.hasCloudAccount);
    const cloudGames = list.filter((p) => p.hasCloudAccount);

    const deletionBullets = [];
    if (localGames.length) {
      const names = localGames.map((p) => `<a href="/privacy/${esc(p.slug)}/#retention">${esc(p.title)}</a>`).join(", ");
      deletionBullets.push(
        `          <li><strong>Local-only games (${names}):</strong> We do not operate backend servers or store player accounts. You can delete all locally saved progress anytime by clearing the app's storage in your device settings or uninstalling the game.</li>`
      );
    }
    if (cloudGames.length) {
      const names = cloudGames.map((p) => `<a href="/privacy/${esc(p.slug)}/#delete-data">${esc(p.title)}</a>`).join(", ");
      deletionBullets.push(
        `          <li><strong>Games with cloud accounts (${names}):</strong> Use the in-game <strong>DELETE ACCOUNT</strong> option in the account screen, or email <a href="mailto:${esc(studioEmail)}">${esc(studioEmail)}</a> with the subject <strong>[Game name] — Data deletion</strong> and your player ID (never send passwords or authentication codes).</li>`
      );
    }

    // Group contact emails cleanly
    const emailMap = new Map();
    emailMap.set(studioEmail, ["General inquiries"]);
    for (const p of list) {
      const em = (p.contactEmail || studioEmail).trim().toLowerCase();
      if (!emailMap.has(em)) emailMap.set(em, []);
      emailMap.get(em).push(p.title);
    }
    const contactBullets = [...emailMap.entries()]
      .map(([em, labels]) => `          <li><strong>${esc(labels.join(" · "))}:</strong> <a href="mailto:${esc(em)}">${esc(em)}</a></li>`)
      .join("\n");

    const footerLinks = list
      .map((p) => `        <a href="/privacy/${esc(p.slug)}/">${esc(p.title)}</a>`)
      .join("\n");

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policies – ${esc(studioName)}</title>
  <meta name="description" content="Privacy policies for ${esc(studioName)} mobile titles and website, including per-game policies and data deletion instructions." />
  <link rel="icon" href="/assets/logo.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Baloo+2:wght@600;800&family=Nunito:wght@400;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/styles.css" />
  <link rel="stylesheet" href="/policy.css" />
</head>
<body>
  <header class="nav">
    <div class="wrap nav-inner">
      <a href="/" class="brand"><img src="/assets/logo.svg" alt="" width="36" height="36" /><span>${esc(studioName)}</span></a>
      <nav class="nav-links">
        <a href="/#games">Games</a>
        <a href="#games">Game Policies</a>
        <a href="#contact">Contact</a>
      </nav>
    </div>
  </header>

  <div class="wrap policy-hero">
    <p class="eyebrow">Your game. Your information.</p>
    <h1>Privacy Policies</h1>
    <p class="lead">Each ${esc(studioName)} title has its own Privacy Policy detailing the exact SDKs, permissions, and data practices used by that game.</p>
    <p class="updated">Last Updated: ${esc(latestDate)}</p>
  </div>

  <div class="wrap policy-layout">
    <nav class="toc" aria-label="On this page">
      <strong>On this page</strong>
      <ol>
        <li><a href="#games">Policies by game</a></li>
${tocGames}
        <li><a href="#delete-data">Delete account &amp; data</a></li>
        <li><a href="#children">Children's privacy</a></li>
        <li><a href="#website">This website &amp; hosting</a></li>
        <li><a href="#contact">Changes &amp; contact</a></li>
      </ol>
    </nav>

    <main class="policy">
      <section id="games">
        <h2>Privacy Policies by Game</h2>
        <p>Select a game below to read its full, dedicated Privacy Policy:</p>

        <div class="policy-game-grid">
${cardsHtml}
        </div>
      </section>

      <section id="delete-data">
        <h2>Request Account or Data Deletion</h2>
        <p>How you delete your data depends on whether the game uses cloud accounts or stores data locally only:</p>
        <ul>
${deletionBullets.join("\n")}
        </ul>
      </section>

      <section id="children">
        <h2>Children's Privacy</h2>
        <p>Our games are intended for a general audience and we do not knowingly collect personal information from children. Parents or guardians who have questions about a child's information or wish to request removal can contact the studio email listed below or the contact address on the relevant game's Privacy Policy page. Please identify the game and avoid sending unnecessary personal details about a child.</p>
      </section>

      <section id="website">
        <h2>This Website &amp; Hosting</h2>
        <p>This website (<code>bearzenogames.com</code>) does not include our own analytics scripts, advertising, contact forms, or player sign-in features. It is hosted on <strong>Vercel</strong>, which may process technical request information (such as visitor IP addresses and server logs) to deliver and secure the website — see the <a href="https://vercel.com/legal/privacy-policy" target="_blank" rel="noopener">Vercel Privacy Policy</a>. Web fonts are loaded from Google Fonts, which receives your IP address and browser information when pages load — see the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google Privacy Policy</a>.</p>
      </section>

      <section id="contact">
        <h2>Changes &amp; Contact</h2>
        <p>We update this page and individual game policies whenever our practices, SDKs, or legal requirements change.</p>
        <ul>
          <li><strong>Studio:</strong> ${esc(studioName)}</li>
${contactBullets}
        </ul>
      </section>
    </main>
  </div>

  <footer class="footer">
    <div class="wrap footer-inner">
      <p>© ${year} ${esc(studioName)}</p>
      <nav>
        <a href="/">Home</a>
${footerLinks}
      </nav>
    </div>
  </footer>
</body>
</html>
`;
  }

  function buildTemplate(kind, info) {
    const studio = info.studioName || "BearZeno Games";
    const title = info.title || "Game Name";
    const pkg = info.gameId || "com.BearZenoGames.NewGame";
    const email = info.email || "softbears.game@gmail.com";

    if (kind === "cloud") {
      return `## 1. About This Policy

${studio} ("we", "us") publishes **${title}** (Android package \`${pkg}\`) on Google Play. This Privacy Policy explains what information is handled when you play the game, why it is used, and the choices you have.

For privacy questions, support, or data requests, contact ${email}.

---

## 2. Information Handled by the Game

- **Game progress and settings:** levels, unlocked content, in-game currency, missions, rewards, and preferences are stored on your device. When cloud services are available, a copy of your save and related metadata can be stored using Unity Cloud Save.
- **Player and account information:** Unity Authentication assigns a player identifier, including for guest sessions. Sign-in providers, where enabled, process the identifiers and authentication information needed to link or restore your game. Do not send us your account password or sign-in codes.
- **Advertising and technical information:** the game uses Google AdMob to show advertisements. Its SDK may process IP addresses, approximate location inferred from IP, advertising and other device identifiers, ad interactions, and diagnostic information.
- **Support messages:** if you email us, we receive your email address and any information you choose to include so we can respond to your request.

---

## 3. Why Information Is Used

Information is used to run the game, save and restore progress, authenticate players, provide and measure ads, apply privacy choices, maintain security, troubleshoot problems, and respond to support and privacy requests.

---

## 4. Service Providers

- Google Privacy Policy: https://policies.google.com/privacy
- Google advertising information: https://policies.google.com/technologies/ads
- Unity Privacy Policy: https://unity.com/legal/privacy-policy

---

## 5. Storage, Retention, and Deletion

Local game data is retained on your device until you clear app storage or uninstall the game. Removing local data does not automatically delete an existing cloud save.

---

## 6. Request Account or Data Deletion

- **Delete account in the game:** where cloud-account features are available, select **DELETE ACCOUNT** in the game's account screen to delete your game account and cloud save.
- **Delete by email:** email ${email} with the subject **${title} — Data deletion** and include your player ID (never send passwords or sign-in codes).

---

## 7. Privacy Choices

Where available, you can review advertising consent choices in the game's Settings menu, or reset/delete your Advertising ID in your Android device settings.

---

## 8. Children's Privacy

**${title}** is intended for a general audience and is not directed at children under 13 (or the minimum digital consent age in your country). Parents or guardians can contact ${email} to request removal of a child's information.

---

## 9. Changes and Contact

We will update this page when the policy changes.

- **Developer:** ${studio}
- **Email:** ${email}
- **App:** ${title} (\`${pkg}\`)`;
    }

    return `${studio} ("we", "our", or "us") built the **${title}** mobile game (package ID: \`${pkg}\`, hereinafter referred to as the "App") as an ad-supported game. This Privacy Policy explains how information is collected, used, and shared when you use our App, and outlines your privacy rights and choices.

By downloading, installing, or playing **${title}**, you agree to the practices described in this Privacy Policy.

---

## 1. Summary of Data Practices

- **No Account Required:** You do not need to create an account, log in, or provide personal details such as your name, email address, or phone number to play.
- **No In-App Purchases:** The App does not process payments or collect financial/billing information.
- **Offline Gameplay with Third-Party Services:** Core gameplay runs locally on your device. The App connects to the internet to display advertisements, collect pseudonymous gameplay analytics and crash diagnostics, and manage privacy consent.

---

## 2. Information We Do Not Collect

We do **not** directly collect or ask you to provide:
- Personal identifiers (such as full name, physical address, phone number, or email address, unless you voluntarily email us for support);
- Account credentials or social media profiles;
- Financial or payment information;
- Precise GPS location, contacts, calendar data, photos, camera, microphone, or external storage files.

---

## 3. Information Stored Locally on Your Device

The App stores gameplay progress and user preferences strictly on your device using local application storage (\`PlayerPrefs\`), including unlocked levels, progress, and audio/vibration preferences. This data is removed if you clear the App's data or uninstall the App.

---

## 4. Third-Party Services & Automatically Collected Data

### A. Google AdMob & Google User Messaging Platform (UMP)
We use **Google AdMob** to serve advertisements and **Google UMP** to present privacy and consent dialogs where legally required (such as in the EEA and UK).
- Google Privacy Policy: https://policies.google.com/privacy
- How Google uses information from partner apps: https://policies.google.com/technologies/partner-sites

### B. GameAnalytics
We use **GameAnalytics** to understand gameplay balance and detect crashes or technical errors using pseudonymous gameplay and diagnostic data.
- GameAnalytics Privacy Policy: https://gameanalytics.com/privacy/

---

## 5. Device Permissions Used

- **Internet & Network State (\`INTERNET\`, \`ACCESS_NETWORK_STATE\`):** Required to load ads, privacy consent prompts, and analytics/error diagnostics.
- **Advertising ID (\`com.google.android.gms.permission.AD_ID\`):** Used by Google AdMob for ad delivery, measurement, and fraud prevention.

---

## 6. How Information Is Used

Collected data is used strictly to operate the game, display advertisements, analyze gameplay balance and crashes, and comply with legal obligations.

---

## 7. Data Retention & Deletion

- **${studio}** does not operate its own backend servers or store your personal data.
- **Local Data:** Clear the App's storage in your device settings or uninstall the App at any time.
- **Third-Party Data:** Retained according to Google AdMob and GameAnalytics policies. You may reset or delete your Android Advertising ID via **Settings > Google > Ads**.

For assistance, contact us at **${email}**.

---

## 8. Children's Privacy

**${title}** is intended for a general audience and is not directed at children under the age of 13 (or the minimum digital consent age in your country, such as 13–16 in the EEA). Parents or guardians may contact **${email}** with any concerns.

---

## 9. Your Privacy Rights (GDPR / UK / US State Laws)

Depending on where you live, you may manage ad personalization consent via the Google UMP dialog (in the EEA/UK) or opt out of personalized advertising via your device privacy/ads settings.

---

## 10. International Data Transfers

Our third-party service providers may process data on servers located outside your country of residence with appropriate legal safeguards.

---

## 11. Changes to This Privacy Policy

We may update this Privacy Policy from time to time. Any updates will be posted on this page with an updated "Last Updated" date.

---

## 12. Contact Us

- **Developer:** ${studio}
- **Email:** ${email}
- **App:** ${title} (\`${pkg}\`)`;
  }

  const api = {
    slugify,
    formatToday,
    parseMarkdown,
    parseImportedMarkdown,
    renderPolicyPage,
    renderPolicyHub,
    buildTemplate,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PolicyGen = api;
})(typeof window !== "undefined" ? window : globalThis);
