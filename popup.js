const DEFAULT_PROFILE = window.JOB_AUTOFILL_DEFAULT_PROFILE;

const PROFILE_FIELDS = [
  ["full_name", "Full Name", "input"],
  ["first_name", "First Name", "input"],
  ["last_name", "Last Name", "input"],
  ["email", "Email", "input"],
  ["phone", "Phone (10 digits)", "input"],
  ["phone_full", "Phone (with code)", "input"],
  ["country", "Country", "input"],
  ["state", "State", "input"],
  ["city", "City", "input"],
  ["location", "Full Location", "input"],
  ["linkedin", "LinkedIn URL", "input"],
  ["github", "GitHub URL", "input"],
  ["portfolio", "Portfolio / Website (optional)", "input"],
  ["degree", "Degree / Qualification", "input"],
  ["university", "University / College", "input"],
  ["cgpa", "CGPA", "input"],
  ["graduation_year", "Graduation Year", "input"],
  ["education_duration", "Education Duration", "input"],
  ["class_12", "Class XII Details", "input"],
  ["class_12_percent", "Class XII %", "input"],
  ["class_10", "Class X Details", "input"],
  ["class_10_percent", "Class X %", "input"],
  ["total_experience", "Total Experience", "input"],
  ["current_company", "Current Company", "input"],
  ["current_title", "Current Role / Title", "input"],
  ["current_duration", "Current Role Duration", "input"],
  ["notice_period", "Notice Period (dropdown)", "input"],
  ["notice_period_text", "Notice Period (text)", "input"],
  ["willing_to_relocate", "Willing to Relocate (Yes/No)", "input"],
  ["employment_type", "Employment Type", "input"],
  ["source", "How did you hear about us?", "input"],
  ["current_ctc", "Current CTC (optional)", "input"],
  ["expected_ctc", "Expected CTC (optional)", "input"],
  ["languages_known", "Languages Fluent In (optional)", "input"],
  ["open_to_travel", "Open to Travel (optional Yes/No)", "input"],
  ["gender", "Gender (optional)", "input"],
  ["languages_programming", "Programming Languages", "input"],
  ["web_skills", "Web Development Skills", "input"],
  ["databases", "Databases & Connectivity", "input"],
  ["hr_platforms", "HR & Operations Platforms", "input"],
  ["research_focus", "Research Focus", "input"],
  ["tools_platforms", "Tools & Platforms", "input"],
  ["primary_skills", "Primary Skills", "textarea"],
  ["secondary_skills", "Secondary Skills", "textarea"],
  ["all_skills", "All Skills", "textarea"],
  ["experience_summary", "Experience Summary", "textarea"],
  ["experience_1", "Experience Entry 1", "textarea"],
  ["experience_2", "Experience Entry 2", "textarea"],
  ["research_projects", "Research & Academic Projects", "textarea"],
  ["technical_projects", "Technical Projects", "textarea"],
  ["extracurriculars", "Extracurricular Activities", "textarea"],
  ["short_bio", "Short Bio / Summary", "textarea"],
];

let activeProfile = { ...DEFAULT_PROFILE, custom_fields: [] };
let lastClData = null;

function updateEmptyBanner() {
  const banner = document.getElementById("empty-profile-banner");
  if (!banner) return;
  const hasBasics = Boolean(activeProfile.full_name || activeProfile.email || activeProfile.phone);
  banner.classList.toggle("hidden", hasBasics);
}

async function loadProfile() {
  const data = await chrome.storage.local.get("jafProfile");
  activeProfile = {
    ...DEFAULT_PROFILE,
    ...(data.jafProfile || {}),
    custom_fields: Array.isArray(data.jafProfile?.custom_fields) ? data.jafProfile.custom_fields : [],
  };
  updateEmptyBanner();
  renderCopyList();
  renderProfileForm();
  renderCustomFields();
}

function showStatus(text, isError = false) {
  const box = document.getElementById("status-box");
  box.textContent = text;
  box.className = `status-box ${isError ? "err-box" : "ok-box"}`;
}

function renderList(id, blockId, items) {
  const block = document.getElementById(blockId);
  const ul = document.getElementById(id);
  ul.innerHTML = "";
  if (!items.length) {
    block.classList.add("hidden");
    return;
  }
  block.classList.remove("hidden");
  for (const item of items) {
    const li = document.createElement("li");
    li.textContent = item;
    ul.appendChild(li);
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function sendToAllFrames(tabId, message) {
  try {
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => true,
    });
    const results = [];
    for (const f of frames) {
      try {
        const res = await chrome.tabs.sendMessage(tabId, message, { frameId: f.frameId });
        if (res) results.push(res);
      } catch (_err) {
        // Ignore restricted/empty frames (e.g., about:blank, chrome://).
      }
    }
    return results;
  } catch (err) {
    throw err;
  }
}

async function handleFill() {
  const tab = await getActiveTab();
  if (!tab?.id || /^chrome:|^edge:|^about:/i.test(tab.url || "")) {
    showStatus("Open a job application web page first.", true);
    return;
  }
  try {
    // Re-inject lazily in case the page was already open before installing.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ["profile.js", "content.js"],
    }).catch(() => {});

    const frameResults = await sendToAllFrames(tab.id, { type: "JAF_FILL", profile: activeProfile });
    const filled = [];
    const missing = [];
    const files = [];
    for (const r of frameResults) {
      filled.push(...(r.filled || []));
      missing.push(...(r.missing || []));
      for (const fu of (r.fileUploads || [])) {
        files.push(`${fu.label}${fu.required ? " (required)" : ""}`);
      }
    }

    document.getElementById("summary-grid").classList.remove("hidden");
    document.getElementById("cnt-filled").textContent = String(filled.length);
    document.getElementById("cnt-missing").textContent = String(missing.length);
    document.getElementById("cnt-files").textContent = String(files.length);

    renderList("list-files", "report-files", files);
    renderList("list-missing", "report-missing", missing);
    renderList("list-filled", "report-filled", filled);

    if (filled.length === 0 && missing.length === 0 && files.length === 0) {
      showStatus("No form fields detected on this page.", true);
    } else {
      showStatus(`Done! Filled ${filled.length} field(s). Check amber/blue highlights, upload your CV, and click Submit.`);
    }
  } catch (err) {
    showStatus(`Could not run on this page: ${err.message || err}`, true);
  }
}

async function handleJumpMissing() {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await sendToAllFrames(tab.id, { type: "JAF_FOCUS_MISSING" }).catch(() => {});
}

async function handleClear() {
  const tab = await getActiveTab();
  if (!tab?.id) return;
  await sendToAllFrames(tab.id, { type: "JAF_CLEAR" }).catch(() => {});
  document.getElementById("status-box").classList.add("hidden");
  document.getElementById("summary-grid").classList.add("hidden");
  renderList("list-files", "report-files", []);
  renderList("list-missing", "report-missing", []);
  renderList("list-filled", "report-filled", []);
}

function renderCopyList() {
  const container = document.getElementById("copy-list");
  container.innerHTML = "";
  const items = [
    ["Full Name", activeProfile.full_name],
    ["Email", activeProfile.email],
    ["Phone", activeProfile.phone],
    ["Phone (Full)", activeProfile.phone_full],
    ["Location", activeProfile.location],
    ["LinkedIn", activeProfile.linkedin],
    ["GitHub", activeProfile.github],
    ["Degree / CGPA", activeProfile.degree],
    ["Education Duration", activeProfile.education_duration],
    ["Class XII", activeProfile.class_12],
    ["Class X", activeProfile.class_10],
    ["Current Role", `${activeProfile.current_title} at ${activeProfile.current_company} (${activeProfile.current_duration})`],
    ["Notice Period", activeProfile.notice_period_text],
    ["Current CTC", activeProfile.current_ctc],
    ["Expected CTC", activeProfile.expected_ctc],
    ["Languages", activeProfile.languages_known],
    ["Programming Languages", activeProfile.languages_programming],
    ["Web Skills", activeProfile.web_skills],
    ["Databases", activeProfile.databases],
    ["HR Platforms", activeProfile.hr_platforms],
    ["Research Focus", activeProfile.research_focus],
    ["Tools & Platforms", activeProfile.tools_platforms],
    ["Primary Skills", activeProfile.primary_skills],
    ["Experience Summary", activeProfile.experience_summary],
    ["Experience 1", activeProfile.experience_1],
    ["Experience 2", activeProfile.experience_2],
    ["Research Projects", activeProfile.research_projects],
    ["Technical Projects", activeProfile.technical_projects],
    ["Extracurriculars", activeProfile.extracurriculars],
    ["Short Bio", activeProfile.short_bio],
  ];
  for (const cf of (activeProfile.custom_fields || [])) {
    if (cf?.label && cf?.value) items.push([cf.label, cf.value]);
  }
  const nonEmpty = items.filter(([, v]) => String(v || "").trim() !== "");

  for (const [label, value] of nonEmpty) {
    const row = document.createElement("div");
    row.className = "copy-item";
    const meta = document.createElement("div");
    meta.className = "copy-meta";
    const lbl = document.createElement("div");
    lbl.className = "copy-label";
    lbl.textContent = label;
    const val = document.createElement("div");
    val.className = "copy-val";
    val.textContent = value;
    meta.append(lbl, val);

    const btn = document.createElement("button");
    btn.className = "copy-btn";
    btn.textContent = "Copy";
    btn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(value);
      btn.textContent = "Copied";
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = "Copy";
        btn.classList.remove("copied");
      }, 1200);
    });

    row.append(meta, btn);
    container.appendChild(row);
  }
}

function renderProfileForm() {
  const form = document.getElementById("profile-form");
  form.innerHTML = "";
  for (const [key, label, kind] of PROFILE_FIELDS) {
    const row = document.createElement("div");
    row.className = "profile-row";
    const lbl = document.createElement("label");
    lbl.textContent = label;
    const input = document.createElement(kind === "textarea" ? "textarea" : "input");
    if (kind !== "textarea") input.type = "text";
    input.name = key;
    input.value = activeProfile[key] || "";
    row.append(lbl, input);
    form.appendChild(row);
  }
}

function renderCustomFields() {
  const list = document.getElementById("custom-fields-list");
  if (!list) return;
  list.innerHTML = "";
  (activeProfile.custom_fields || []).forEach((cf, idx) => {
    const row = document.createElement("div");
    row.className = "custom-item";
    const kIn = document.createElement("input");
    kIn.type = "text";
    kIn.value = cf.label || "";
    kIn.placeholder = "Label / keyword";
    kIn.addEventListener("input", () => {
      activeProfile.custom_fields[idx].label = kIn.value;
    });
    const vIn = document.createElement("input");
    vIn.type = "text";
    vIn.value = cf.value || "";
    vIn.placeholder = "Value";
    vIn.addEventListener("input", () => {
      activeProfile.custom_fields[idx].value = vIn.value;
    });
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del-btn";
    del.textContent = "X";
    del.addEventListener("click", async () => {
      activeProfile.custom_fields.splice(idx, 1);
      await chrome.storage.local.set({ jafProfile: activeProfile });
      renderCustomFields();
      renderCopyList();
    });
    row.append(kIn, vIn, del);
    list.appendChild(row);
  });
}

async function addCustomField() {
  const lEl = document.getElementById("custom-new-label");
  const vEl = document.getElementById("custom-new-value");
  const label = lEl.value.trim();
  const value = vEl.value.trim();
  if (!label || !value) return;
  if (!Array.isArray(activeProfile.custom_fields)) activeProfile.custom_fields = [];
  activeProfile.custom_fields.push({ label, value });
  lEl.value = "";
  vEl.value = "";
  await chrome.storage.local.set({ jafProfile: activeProfile });
  renderCustomFields();
  renderCopyList();
  const saved = document.getElementById("profile-saved");
  saved.classList.remove("hidden");
  setTimeout(() => saved.classList.add("hidden"), 1500);
}

async function saveProfile() {
  const form = document.getElementById("profile-form");
  const updated = { ...activeProfile };
  for (const [key] of PROFILE_FIELDS) {
    const el = form.elements.namedItem(key);
    if (el) updated[key] = el.value.trim();
  }
  updated.custom_fields = (activeProfile.custom_fields || [])
    .map((cf) => ({ label: String(cf.label || "").trim(), value: String(cf.value || "").trim() }))
    .filter((cf) => cf.label && cf.value);
  await chrome.storage.local.set({ jafProfile: updated });
  activeProfile = updated;
  updateEmptyBanner();
  renderCustomFields();
  renderCopyList();
  const saved = document.getElementById("profile-saved");
  saved.classList.remove("hidden");
  setTimeout(() => saved.classList.add("hidden"), 1800);
}

async function resetProfile() {
  await chrome.storage.local.remove("jafProfile");
  activeProfile = { ...DEFAULT_PROFILE, custom_fields: [] };
  updateEmptyBanner();
  renderCopyList();
  renderProfileForm();
  renderCustomFields();
}

function showCvStatus(text, isError = false) {
  const box = document.getElementById("cv-upload-status");
  if (!box) return;
  box.textContent = text;
  box.className = `status-box ${isError ? "err-box" : "ok-box"}`;
}

const PRESERVED_USER_KEYS = new Set([
  "notice_period", "notice_period_text", "willing_to_relocate", "employment_type",
  "source", "current_ctc", "expected_ctc", "languages_known", "open_to_travel", "gender",
]);

async function applyParsedCv(rawText, sourceLabel) {
  const parser = window.JOB_AUTOFILL_CV_PARSER;
  if (!parser) throw new Error("CV parser not loaded.");
  const extracted = parser.parseCvText(rawText);
  const keys = Object.keys(extracted).filter((k) => k !== "raw_cv_text" && String(extracted[k] || "").trim() !== "");
  if (!keys.length) {
    showCvStatus("Could not recognize standard CV fields. Try editing fields manually or pasting cleaner text.", true);
    return;
  }
  const merged = { ...DEFAULT_PROFILE };
  for (const key of PRESERVED_USER_KEYS) {
    if (String(activeProfile[key] || "").trim() !== "") merged[key] = activeProfile[key];
  }
  Object.assign(merged, extracted);
  // Keep user custom fields intact
  merged.custom_fields = Array.isArray(activeProfile.custom_fields) ? activeProfile.custom_fields : [];
  await chrome.storage.local.set({ jafProfile: merged });
  activeProfile = merged;
  updateEmptyBanner();
  renderProfileForm();
  renderCustomFields();
  renderCopyList();
  showCvStatus(`Extracted ${keys.length} field(s) from ${sourceLabel}. Review below and edit anything missing.`);
}

async function handleCvFileUpload(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    showCvStatus(`Reading ${file.name}...`);
    const text = await window.JOB_AUTOFILL_CV_PARSER.extractCvFileText(file);
    await applyParsedCv(text, file.name);
  } catch (err) {
    showCvStatus(err.message || String(err), true);
  } finally {
    ev.target.value = "";
  }
}

async function handlePasteCvParse() {
  const txt = document.getElementById("cv-paste-text").value.trim();
  if (txt.length < 20) {
    showCvStatus("Paste your resume text first (at least a few lines).", true);
    return;
  }
  try {
    await applyParsedCv(txt, "pasted CV text");
  } catch (err) {
    showCvStatus(err.message || String(err), true);
  }
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.getElementById("btn-fill").addEventListener("click", handleFill);
document.getElementById("btn-next").addEventListener("click", handleJumpMissing);
document.getElementById("btn-clear").addEventListener("click", handleClear);
document.getElementById("btn-save-profile").addEventListener("click", saveProfile);
document.getElementById("btn-reset-profile").addEventListener("click", resetProfile);
document.getElementById("btn-add-custom").addEventListener("click", addCustomField);
document.getElementById("cv-file-input").addEventListener("change", handleCvFileUpload);
document.getElementById("btn-parse-paste").addEventListener("click", handlePasteCvParse);

// ---------- Tailored Cover Letter Generator (100% dynamic from uploaded CV, exact example PDF layout) ----------

function showClStatus(text, isError = false) {
  const box = document.getElementById("cl-status");
  box.textContent = text;
  box.className = `status-box ${isError ? "err-box" : "ok-box"}`;
}

function sanitizeDashes(text) {
  return String(text || "").replace(/\u2014/g, " - ").replace(/\u2013/g, "-").trim();
}

function inferTrack(role, jd, selected) {
  if (selected && selected !== "auto") return selected;
  const hay = `${role} ${jd}`.toLowerCase();
  if (/\b(hr|human resource|people ops|people operations|hris|onboarding|payroll|admin|compliance|founder's office)\b/.test(hay)) {
    return "hr";
  }
  if (/\b(ai|ml|machine learning|deep learning|data analyst|analytics|mis|dashboard|rag|llm|nlp|python)\b/.test(hay)) {
    return "ai";
  }
  return "it";
}

function formatIsoToday() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const KNOWN_SKILLS_CATALOG = [
  "Django", "Flask", "FastAPI", "OpenCV", "Bootstrap", "PostgreSQL", "MySQL", "MongoDB", "SQLite",
  "SQL", "React.js", "Next.js", "Angular", "Vue.js", "Node.js", "Express.js", "TypeScript",
  "JavaScript", "Python", "Java", "C++", "C#", "PHP", "Spring Boot", "AWS", "Azure", "GCP",
  "Docker", "Kubernetes", "Redis", "GraphQL", "REST API", "TensorFlow", "PyTorch", "RAG", "LLM",
  "UiPath", "Power Automate", "Automation Anywhere", "Blue Prism", "Playwright", "Selenium", "Robot Framework",
  "Deluge", "Zoho Books", "Zoho ERP", "Zoho CRM", "Zoho Creator", "Zoho Analytics", "Zoho Desk",
  "Zoho Recruit", "Salesforce", "SAP Fieldglass", "Beeline", "Workday", "Keka", "Darwinbox",
  "Power BI", "Tableau", "Excel", "Payroll", "PF/ESIC", "HTML5", "CSS3", "Git", "GitHub", "Solidity",
];

function detectGapsAndMatches(role, jd, cvBlob) {
  const jdHay = `${role} ${jd}`;
  const cvLow = cvBlob.toLowerCase();
  const matched = [];
  const gaps = [];

  for (const term of KNOWN_SKILLS_CATALOG) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
    if (!re.test(jdHay)) continue;
    const alt = term.replace(/\.js$/i, "").toLowerCase();
    if (cvLow.includes(term.toLowerCase()) || (alt.length >= 3 && cvLow.includes(alt))) {
      matched.push(term);
    } else {
      gaps.push(term);
    }
  }
  return { matched: matched.slice(0, 8), gaps: gaps.slice(0, 6) };
}

function truncateAtSentenceOrWord(text, maxLen) {
  const s = sanitizeDashes(text).replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  const slice = s.slice(0, maxLen);
  const lastPeriod = slice.lastIndexOf(". ");
  if (lastPeriod >= maxLen * 0.45) return slice.slice(0, lastPeriod + 1).trim();
  // Prefer finishing the current sentence up to +140 chars if close
  const nextPeriod = s.indexOf(". ", maxLen);
  if (nextPeriod !== -1 && nextPeriod <= maxLen + 140) return s.slice(0, nextPeriod + 1).trim();
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= maxLen * 0.55 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:\-|]+$/, "").trim()}.`;
}

function summarizeSkillsList(raw, maxItems = 9) {
  if (!raw) return "";
  const seen = new Set();
  const items = [];
  for (const part of String(raw).split(",")) {
    const clean = sanitizeDashes(part).replace(/[.,]\s*$/, "").trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      items.push(clean);
    }
  }
  return items.slice(0, maxItems).join(", ");
}

function buildTailoredCoverLetterData({ company, role, recipient, companyLocation, track, jd, profile }) {
  const safeCompany = sanitizeDashes(company);
  const safeRole = sanitizeDashes(role);
  const safeRecipient = sanitizeDashes(recipient) || "Hiring Team";
  const safeCompLoc = sanitizeDashes(companyLocation || profile.location || "");
  const resolvedTrack = inferTrack(safeRole, jd, track);
  const fullName = sanitizeDashes(profile.full_name || "Candidate");
  const dateStr = formatIsoToday();

  const cvBlob = [
    profile.all_skills, profile.languages_programming, profile.web_skills,
    profile.databases, profile.hr_platforms, profile.tools_platforms,
    profile.research_focus, profile.experience_summary, profile.research_projects,
    profile.technical_projects, profile.raw_cv_text,
  ].filter(Boolean).join(" ");

  const { matched, gaps } = detectGapsAndMatches(safeRole, jd, cvBlob);

  // Paragraph 1: Opening
  const eduPhrase = profile.degree
    ? `I am currently pursuing/hold ${sanitizeDashes(profile.degree)}${profile.university ? ` at ${sanitizeDashes(profile.university)}` : ""}${profile.cgpa && !profile.degree.includes(profile.cgpa) ? ` (CGPA: ${profile.cgpa}${profile.graduation_year ? `, ${profile.graduation_year}` : ""})` : ""}.`
    : "";
  const trackLabel = resolvedTrack === "hr"
    ? "HR operations, structured workflows, and stakeholder coordination"
    : resolvedTrack === "ai"
      ? "Python, automation/AI projects, and software fundamentals"
      : "software development, databases, and collaborative engineering";
  const locClause = safeCompLoc ? ` in ${safeCompLoc.split(",")[0].trim()}` : "";
  const p1 = `I am writing to apply for the ${safeRole} position at ${safeCompany}${locClause}. ${eduPhrase ? `${eduPhrase} ` : ""}I am excited to bring my background in ${trackLabel} to your team.`.replace(/\s+/g, " ").trim();

  // Paragraph 2: Evidence pulled cleanly from uploaded CV (no mid-word cuts)
  const p2Parts = [];
  if (profile.experience_summary) {
    p2Parts.push(truncateAtSentenceOrWord(profile.experience_summary, 420));
  } else if (profile.current_title && profile.current_company) {
    p2Parts.push(`In my role as ${profile.current_title} at ${profile.current_company}, I built strong hands-on execution and communication habits.`);
  }
  const projText = [profile.research_projects, profile.technical_projects].filter(Boolean).join(" ");
  if (projText) {
    p2Parts.push(truncateAtSentenceOrWord(projText, 420));
  }
  if (!p2Parts.length && profile.short_bio) {
    p2Parts.push(truncateAtSentenceOrWord(profile.short_bio, 420));
  }
  const p2 = p2Parts.join(" ").trim() || `My hands-on skills across ${summarizeSkillsList(profile.primary_skills || profile.all_skills, 7) || "my core domain"} align closely with the responsibilities outlined for this role.`;

  // Paragraph 3: Honest gap transparency paragraph (matching both example PDFs!)
  let p3 = "";
  if (gaps.length > 0) {
    const gapList = gaps.length === 1
      ? gaps[0]
      : `${gaps.slice(0, -1).join(", ")}, or ${gaps[gaps.length - 1]}`;
    const foundation = matched.length > 0
      ? matched.join(", ")
      : (summarizeSkillsList(profile.primary_skills, 5) || "my core technical and analytical");
    p3 = `To be transparent, I have not yet worked hands-on with ${gapList}. However, my foundation in ${foundation} gives me a solid base to pick up those areas quickly.`;
  }

  // Paragraph 4: Notice period + closing
  const noticePhrase = profile.notice_period_text
    ? `Please note that I currently have a ${sanitizeDashes(profile.notice_period_text)} notice period to fulfill. `
    : "";
  const p4 = `${noticePhrase}Thank you for considering my application, and I would welcome the opportunity to discuss how I can contribute to your team.`;

  // 3 concise, non-repetitive summary bullets matching exact example PDF style
  const progDbRaw = [profile.languages_programming, profile.databases].filter(Boolean).join(", ");
  const webRaw = profile.web_skills || "";
  const toolsRaw = profile.tools_platforms || "";
  const bullets = [];
  if (resolvedTrack === "hr") {
    if (profile.hr_platforms) bullets.push({ label: "HR & Operations Platforms", text: summarizeSkillsList(profile.hr_platforms, 8) });
    if (progDbRaw || webRaw || profile.primary_skills) {
      bullets.push({ label: "Technical & Data Skills", text: summarizeSkillsList(progDbRaw || webRaw || profile.primary_skills, 8) });
    }
    bullets.push({ label: "Education & Experience", text: sanitizeDashes([profile.current_title && profile.current_company ? `${profile.current_title} at ${profile.current_company}` : "", profile.degree].filter(Boolean).join("; ") || "See attached CV") });
  } else if (resolvedTrack === "ai") {
    if (progDbRaw || profile.primary_skills) {
      bullets.push({ label: "Programming & Databases", text: summarizeSkillsList(progDbRaw || profile.primary_skills, 10) });
    }
    if (profile.research_focus || profile.research_projects) {
      bullets.push({ label: "AI, IDP & Research Focus", text: summarizeSkillsList(profile.research_focus, 8) || truncateAtSentenceOrWord(profile.research_projects, 120) });
    }
    if (toolsRaw || profile.degree) {
      bullets.push({ label: "Automation Tools & Academics", text: sanitizeDashes([toolsRaw ? summarizeSkillsList(toolsRaw, 6) : "", profile.degree].filter(Boolean).join("; ")) });
    }
  } else {
    if (progDbRaw || profile.primary_skills) {
      bullets.push({ label: "Programming & Databases", text: summarizeSkillsList(progDbRaw || profile.primary_skills, 10) });
    }
    if (webRaw || toolsRaw) {
      bullets.push({ label: "Frameworks & Tools", text: summarizeSkillsList([webRaw, toolsRaw].filter(Boolean).join(", "), 8) });
    } else if (profile.hr_platforms) {
      bullets.push({ label: "Operations & Tools", text: summarizeSkillsList(profile.hr_platforms, 8) });
    }
    bullets.push({ label: "Project & Academic Base", text: sanitizeDashes([profile.experience_1 || (profile.current_title && profile.current_company ? `${profile.current_title} at ${profile.current_company}` : ""), profile.degree].filter(Boolean).join("; ") || "See attached CV") });
  }

  const paragraphs = [p1, p2, p3, p4].filter(Boolean);
  const plainLines = [
    fullName.toUpperCase(),
    [profile.location, profile.phone_full || profile.phone, profile.email].filter(Boolean).join(" | "),
    [profile.github ? `GitHub: ${profile.github}` : "", profile.linkedin ? `LinkedIn: ${profile.linkedin}` : ""].filter(Boolean).join(" | "),
    "",
    dateStr,
    safeRecipient,
    safeCompany,
    ...(safeCompLoc ? [safeCompLoc] : []),
    "",
    `Subject: Application for ${safeRole} - ${fullName}`,
    "",
    `Dear ${safeRecipient},`,
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    ...bullets.slice(0, 3).map((b) => `- ${b.label}: ${b.text}`),
    "",
    "Sincerely,",
    fullName,
    [profile.phone_full || profile.phone, profile.email].filter(Boolean).join(" | "),
  ];

  return {
    fullName,
    role: safeRole,
    location: sanitizeDashes(profile.location || ""),
    phone: sanitizeDashes(profile.phone_full || profile.phone || ""),
    email: sanitizeDashes(profile.email || ""),
    github: sanitizeDashes(profile.github || ""),
    linkedin: sanitizeDashes(profile.linkedin || ""),
    dateStr,
    recipient: safeRecipient,
    company: safeCompany,
    companyLocation: safeCompLoc,
    subject: `Application for ${safeRole} - ${fullName}`,
    salutation: `Dear ${safeRecipient},`,
    paragraphs,
    bullets: bullets.slice(0, 3),
    plainText: sanitizeDashes(plainLines.join("\n")),
  };
}

async function detectPageForCl() {
  const tab = await getActiveTab();
  if (!tab?.id || /^chrome:|^edge:|^about:/i.test(tab.url || "")) {
    showClStatus("Open a job listing tab first.", true);
    return;
  }
  await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    files: ["profile.js", "content.js"],
  }).catch(() => {});

  const results = await sendToAllFrames(tab.id, { type: "JAF_GET_PAGE_INFO" });
  const top = results[0];
  if (!top) {
    showClStatus("Could not read this page. Enter Company and Role manually.", true);
    return;
  }
  const titleParts = (top.title || "").split(/\s*[\|\-:]\s*/).map((s) => s.trim()).filter(Boolean);
  const companyGuess = top.siteName || (titleParts.length > 1 ? titleParts[titleParts.length - 1] : top.hostGuess);
  const roleGuess = top.h1 || titleParts[0] || "";

  if (companyGuess && !document.getElementById("cl-company").value.trim()) {
    document.getElementById("cl-company").value = sanitizeDashes(companyGuess);
  }
  if (roleGuess && !document.getElementById("cl-role").value.trim()) {
    document.getElementById("cl-role").value = sanitizeDashes(roleGuess);
  }
  if (activeProfile.location && !document.getElementById("cl-location").value.trim()) {
    document.getElementById("cl-location").value = activeProfile.location;
  }
  if (top.snippet && !document.getElementById("cl-jd").value.trim()) {
    document.getElementById("cl-jd").value = top.snippet.slice(0, 1800);
  }
  showClStatus("Page details detected. Review Company/Role and click Generate Letter.");
}

function handleGenerateCl() {
  if (!activeProfile.full_name) {
    showClStatus("Upload your CV in the Profile tab first so the letter uses your real details.", true);
    return;
  }
  const company = document.getElementById("cl-company").value.trim();
  const role = document.getElementById("cl-role").value.trim();
  if (!company || !role) {
    showClStatus("Enter both Company Name and Role Title first.", true);
    return;
  }
  const data = buildTailoredCoverLetterData({
    company,
    role,
    recipient: document.getElementById("cl-recipient").value.trim(),
    companyLocation: document.getElementById("cl-location").value.trim(),
    track: document.getElementById("cl-track").value,
    jd: document.getElementById("cl-jd").value.trim(),
    profile: activeProfile,
  });
  lastClData = data;
  document.getElementById("cl-output").value = data.plainText;
  document.getElementById("cl-output-wrap").classList.remove("hidden");
  showClStatus("Tailored cover letter ready (matches executive PDF layout, 0 em/en dashes).");
}

async function handleCopyCl() {
  const text = document.getElementById("cl-output").value.trim();
  if (!text) return;
  await navigator.clipboard.writeText(text);
  showClStatus("Cover letter copied to clipboard.");
}

async function handleInsertCl() {
  const text = document.getElementById("cl-output").value.trim();
  if (!text) return;
  const tab = await getActiveTab();
  if (!tab?.id) return;
  const results = await sendToAllFrames(tab.id, { type: "JAF_INSERT_CL", text });
  const hit = results.find((r) => r?.inserted);
  if (hit) {
    showClStatus(`Inserted into "${hit.label}". Review before submitting.`);
  } else {
    showClStatus("No cover letter textarea found on this page. Use Copy or Save PDF instead.", true);
  }
}

function syncEditsIntoClData(baseData, editedText) {
  if (!editedText || editedText.trim() === (baseData.plainText || "").trim()) return baseData;
  const lines = editedText.replace(/\r/g, "").split("\n");
  const dearIdx = lines.findIndex((l) => /^Dear\s+/i.test(l.trim()));
  const signIdx = lines.findIndex((l, i) => i > dearIdx && /^Sincerely\s*,?$/i.test(l.trim()));
  if (dearIdx === -1 || signIdx === -1) return baseData;
  const salutation = sanitizeDashes(lines[dearIdx].trim());
  const bodyLines = lines.slice(dearIdx + 1, signIdx);
  const paragraphs = [];
  const bullets = [];
  let cur = [];
  for (const raw of bodyLines) {
    const line = sanitizeDashes(raw.trim());
    if (!line) {
      if (cur.length) { paragraphs.push(cur.join(" ")); cur = []; }
      continue;
    }
    if (/^-\s+/.test(line)) {
      if (cur.length) { paragraphs.push(cur.join(" ")); cur = []; }
      const item = line.replace(/^-\s+/, "");
      const colon = item.indexOf(":");
      if (colon > 0 && colon < 45) {
        bullets.push({ label: item.slice(0, colon).trim(), text: item.slice(colon + 1).trim() });
      } else {
        bullets.push({ label: "Highlight", text: item });
      }
      continue;
    }
    cur.push(line);
  }
  if (cur.length) paragraphs.push(cur.join(" "));
  return { ...baseData, salutation, paragraphs, bullets };
}

function handleSavePdfCl() {
  if (!lastClData) handleGenerateCl();
  if (!lastClData) return;
  const writer = window.JOB_AUTOFILL_PDF_WRITER;
  if (!writer) {
    showClStatus("PDF generator script not loaded. Reload the extension.", true);
    return;
  }
  try {
    const editedText = document.getElementById("cl-output").value;
    const finalData = syncEditsIntoClData(lastClData, editedText);
    const filename = writer.downloadCoverLetterPdf(finalData);
    showClStatus(`Downloaded ${filename} to your Downloads folder.`);
  } catch (err) {
    showClStatus(`Could not generate PDF: ${err.message || err}`, true);
  }
}

document.getElementById("btn-cl-detect").addEventListener("click", detectPageForCl);
document.getElementById("btn-cl-gen").addEventListener("click", handleGenerateCl);
document.getElementById("btn-cl-copy").addEventListener("click", handleCopyCl);
document.getElementById("btn-cl-insert").addEventListener("click", handleInsertCl);
document.getElementById("btn-cl-pdf").addEventListener("click", handleSavePdfCl);

loadProfile();
