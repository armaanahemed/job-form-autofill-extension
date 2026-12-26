(() => {
  if (window.__jobAutofillLoaded) return;
  window.__jobAutofillLoaded = true;

  const FILLED_ATTR = "data-jaf-filled";
  const MISSING_ATTR = "data-jaf-missing";
  const FILE_ATTR = "data-jaf-file";

  // Recursively query inside open Shadow DOM roots (fixes SmartRecruiters <spl-*> web components).
  function queryAllDeep(root, selector, out = []) {
    if (!root || !root.querySelectorAll) return out;
    root.querySelectorAll(selector).forEach((el) => out.push(el));
    root.querySelectorAll("*").forEach((el) => {
      if (el.shadowRoot) queryAllDeep(el.shadowRoot, selector, out);
    });
    return out;
  }

  function closestDeep(el, selector) {
    let cur = el;
    while (cur) {
      if (cur.nodeType === 1 && cur.matches && cur.matches(selector)) return cur;
      const root = cur.getRootNode && cur.getRootNode();
      cur = cur.parentElement || (root && root.host ? root.host : null);
    }
    return null;
  }

  function injectStyles(root = document) {
    if (root === document) {
      if (!document.getElementById("jaf-highlight-styles")) {
        const style = document.createElement("style");
        style.id = "jaf-highlight-styles";
        style.textContent = `
          [${FILLED_ATTR}="1"] {
            outline: 2px solid #16a34a !important;
            outline-offset: 1px !important;
            background-color: rgba(22, 163, 74, 0.06) !important;
          }
          [${MISSING_ATTR}="1"] {
            outline: 2.5px solid #d97706 !important;
            outline-offset: 2px !important;
            background-color: rgba(217, 119, 6, 0.09) !important;
          }
          [${FILE_ATTR}="1"] {
            outline: 2.5px dashed #2563eb !important;
            outline-offset: 2px !important;
            background-color: rgba(37, 99, 235, 0.08) !important;
          }
        `;
        (document.head || document.documentElement).appendChild(style);
      }
      return;
    }
    if (root.getElementById && !root.getElementById("jaf-highlight-styles")) {
      const style = document.createElement("style");
      style.id = "jaf-highlight-styles";
      style.textContent = `
        [${FILLED_ATTR}="1"] { outline: 2px solid #16a34a !important; outline-offset: 1px !important; }
        [${MISSING_ATTR}="1"] { outline: 2.5px solid #d97706 !important; outline-offset: 2px !important; }
        [${FILE_ATTR}="1"] { outline: 2.5px dashed #2563eb !important; outline-offset: 2px !important; }
      `;
      root.appendChild(style);
    }
  }

  function clearHighlights() {
    queryAllDeep(document, `[${FILLED_ATTR}],[${MISSING_ATTR}],[${FILE_ATTR}]`).forEach((el) => {
      el.removeAttribute(FILLED_ATTR);
      el.removeAttribute(MISSING_ATTR);
      el.removeAttribute(FILE_ATTR);
    });
  }

  function isVisible(el) {
    if (!el || el.disabled || el.type === "hidden") return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0 || el.type === "file") return true;
    const host = el.getRootNode && el.getRootNode().host;
    if (host) {
      const hRect = host.getBoundingClientRect();
      return hRect.width > 0 || hRect.height > 0;
    }
    return false;
  }

  function getFieldText(el) {
    const parts = [];
    const rootNode = el.getRootNode && el.getRootNode();
    if (el.id && rootNode && rootNode.querySelector) {
      const lbl = rootNode.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) parts.push(lbl.innerText || lbl.textContent || "");
    }
    const parentLabel = closestDeep(el, "label");
    if (parentLabel) parts.push(parentLabel.innerText || parentLabel.textContent || "");

    const container = closestDeep(
      el,
      ".hs-form-field, .form-group, .field, [role='listitem'], .freebirdFormviewerComponentsQuestionBaseRoot, .spl-form-field, spl-form-field, spl-input, spl-textarea, spl-autocomplete, spl-select, spl-dropdown, [data-test*='question'], [data-test*='field']"
    );
    if (container) {
      const heading = container.querySelector(
        "label, [role='heading'], legend, .M7eMe, .question-title, .spl-form-element-label, [slot='label']"
      );
      if (heading) parts.push(heading.innerText || heading.textContent || "");
      parts.push(
        container.getAttribute("label") || "",
        container.getAttribute("aria-label") || "",
        container.getAttribute("placeholder") || "",
        container.getAttribute("data-test") || ""
      );
      if (container.shadowRoot) {
        const shLbl = container.shadowRoot.querySelector("label, [part='label'], .label");
        if (shLbl) parts.push(shLbl.innerText || shLbl.textContent || "");
      }
    }

    const qBlock = closestDeep(el, "[data-test='question'], oc-screening-question, .question, .form-field, fieldset");
    if (qBlock) {
      const qTitle = qBlock.querySelector("h2, h3, h4, label, legend, .title, .label");
      if (qTitle) parts.push(qTitle.innerText || qTitle.textContent || "");
    }

    const host = rootNode && rootNode.host;
    if (host) {
      parts.push(
        host.getAttribute("label") || "",
        host.getAttribute("aria-label") || "",
        host.getAttribute("placeholder") || "",
        host.getAttribute("name") || "",
        host.getAttribute("id") || "",
        host.getAttribute("data-test") || ""
      );
      if (host.previousElementSibling) {
        parts.push(host.previousElementSibling.innerText || host.previousElementSibling.textContent || "");
      }
    }

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach((id) => {
        const ref = (rootNode && rootNode.getElementById && rootNode.getElementById(id)) || document.getElementById(id);
        if (ref) parts.push(ref.innerText || ref.textContent || "");
      });
    }

    parts.push(
      el.getAttribute("aria-label") || "",
      el.getAttribute("placeholder") || "",
      el.getAttribute("name") || "",
      el.getAttribute("id") || "",
      el.getAttribute("autocomplete") || ""
    );

    return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function isRequiredField(el) {
    if (el.required || el.getAttribute("aria-required") === "true") return true;
    const host = el.getRootNode && el.getRootNode().host;
    if (host && (host.hasAttribute("required") || host.getAttribute("aria-required") === "true")) return true;
    const container = closestDeep(el, ".hs-form-field, [role='listitem'], .form-group, .field, spl-form-field, [data-test='question'], fieldset");
    if (container) {
      if (container.querySelector(".hs-form-required, .vnumgf, [aria-label*='Required']")) return true;
      const lbl = container.querySelector("label, [role='heading'], legend");
      if (lbl && /\*/.test(lbl.innerText || "")) return true;
    }
    const txt = getFieldText(el);
    return /\*/.test(txt);
  }

  // Native value setter + composed events so React / Angular / HubSpot / Shadow DOM web components update state.
  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true, composed: true }));
    const rootNode = el.getRootNode && el.getRootNode();
    if (rootNode && rootNode.host) {
      rootNode.host.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      rootNode.host.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }
  }

  function matchSelectOption(selectEl, candidates) {
    const opts = Array.from(selectEl.options).filter((o) => o.value !== "" && !/please select|select an option|^choose$/i.test(o.text.trim()));
    for (const raw of candidates) {
      if (!raw) continue;
      const target = raw.toLowerCase().trim();
      let found = opts.find((o) => o.text.toLowerCase().trim() === target || o.value.toLowerCase().trim() === target);
      if (found) return found;
      found = opts.find((o) => o.text.toLowerCase().includes(target) || o.value.toLowerCase().includes(target));
      if (found) return found;
    }
    return null;
  }

  function matchCustomField(labelText, p) {
    const custom = Array.isArray(p.custom_fields) ? p.custom_fields : [];
    for (const cf of custom) {
      const k = String(cf?.label || "").trim().toLowerCase();
      const v = String(cf?.value || "").trim();
      if (!k || !v) continue;
      if (labelText.includes(k)) return v;
    }
    return null;
  }

  function resolveValue(labelText, el, p) {
    const t = labelText;
    const type = (el.type || "").toLowerCase();

    // Always block ultra-sensitive security/ID fields
    if (/password|otp|aadhaar|pan\b|passport|bank|ssn|caste|race|ethnic|veteran|disabilit|last six month|last 6 month|appeared for interview|worked here before|previously applied|position apply|role applying|applying for/.test(t)) {
      return null;
    }

    // Check user-saved custom fields first (so user can override/add anything)
    const customHit = matchCustomField(t, p);
    if (customHit !== null) {
      return el.tagName === "SELECT" ? [customHit] : customHit;
    }

    // Optional user-configured fields (only filled if the user entered them in Profile tab)
    if (/current\s*(ctc|salary|package|compensation)/.test(t)) return p.current_ctc ? (el.tagName === "SELECT" ? [p.current_ctc] : p.current_ctc) : null;
    if (/expected\s*(ctc|salary|package|compensation)|salary expectation/.test(t)) return p.expected_ctc ? (el.tagName === "SELECT" ? [p.expected_ctc] : p.expected_ctc) : null;
    if (/gender|\bsex\b/.test(t)) return p.gender ? (el.tagName === "SELECT" ? [p.gender] : p.gender) : null;
    if (/languages?.*(fluent|known|speak|read|write)|how many languages/.test(t)) return p.languages_known ? p.languages_known : null;
    if (/travel|travelling/.test(t)) return p.open_to_travel ? (el.tagName === "SELECT" ? [p.open_to_travel] : p.open_to_travel) : null;
    if (/dob|date of birth|birthday/.test(t)) return null;

    if (el.tagName === "SELECT") {
      if (/country/.test(t)) return [p.country];
      if (/\bstate\b|province|union territory/.test(t)) return [p.state];
      if (/notice/.test(t)) return [p.notice_period, p.notice_period_text, "60", "2 month"];
      if (/relocat/.test(t)) return [p.willing_to_relocate];
      if (/how did you (know|hear)|source/.test(t)) return [p.source];
      if (/total experience|overall experience/.test(t)) return [p.total_experience, "0", "0-1"];
      if (/fulltime|full-time|full time|contractual/.test(t)) return p.employment_type ? [p.employment_type, "Fulltime", "Full-time"] : null;
      return null;
    }

    if (type === "email" || /\bemail\b|e-mail/.test(t)) return p.email;
    if (type === "tel" || /\bphone\b|\bmobile\b|contact number|whatsapp/.test(t)) return p.phone;
    if (/linkedin/.test(t)) return p.linkedin;
    if (/github/.test(t)) return p.github;
    if (/gitlab/.test(t)) return null;
    if (/portfolio|personal website/.test(t)) return p.portfolio || null;

    if (/first[\s_-]*name|given[\s_-]*name|fname/.test(t)) return p.first_name;
    if (/middle[\s_-]*name/.test(t)) return null;
    if (/last[\s_-]*name|surname|family[\s_-]*name|lname/.test(t)) return p.last_name;
    if (/\bfull[\s_-]*name\b|\byour name\b|\bcandidate name\b|\bapplicant name\b|\bname\b/.test(t) && !/company|organization|employer|university|college|school|reference|file/.test(t)) {
      return p.full_name;
    }

    if (/\bcountry\b/.test(t)) return p.country;
    if (/\bstate\b|union territory|province/.test(t)) return p.state;
    if (/current location|base location|\bcity\b|town/.test(t)) return p.city;
    if (/\baddress\b/.test(t) && !/email/.test(t)) return p.location;

    if (/12th|class\s*12|xii|hsc|higher secondary/.test(t)) return /%|percent|score|marks/.test(t) ? p.class_12_percent : p.class_12;
    if (/10th|class\s*10|\bx\b|ssc|matric/.test(t)) return /%|percent|score|marks/.test(t) ? p.class_10_percent : p.class_10;
    if (/highest qualification|degree|educational qualification|education/.test(t)) return p.degree;
    if (/university|college|institution/.test(t)) return p.university;
    if (/cgpa|gpa|percentage|grade/.test(t)) return p.cgpa;
    if (/graduation year|passing year|passed out|year of passing/.test(t)) return p.graduation_year;

    if (/current organization|current company|current employer/.test(t)) return p.current_company;
    if (/current designation|current job title|current role/.test(t)) return p.current_title;
    if (/notice period/.test(t)) return p.notice_period;

    if (/primary skill/.test(t)) return p.primary_skills;
    if (/secondary skill/.test(t)) return p.secondary_skills;
    if (/\bskills\b|tech stack/.test(t)) return p.all_skills;

    if (/project/.test(t) && el.tagName === "TEXTAREA") return `${p.research_projects}\n\n${p.technical_projects}`;
    if (/experience|work history/.test(t) && el.tagName === "TEXTAREA") {
      return p.experience_summary || [p.experience_1, p.experience_2].filter(Boolean).join("\n\n") || null;
    }
    if (/summary|about yourself|tell us about|brief bio|bio\b|intro/.test(t) && el.tagName === "TEXTAREA") {
      return p.short_bio;
    }

    return null;
  }

  function extractPageInfo() {
    const h1 = document.querySelector("h1")?.innerText?.trim() || "";
    const metaSite = document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() || "";
    const hostParts = location.hostname.replace(/^www\./, "").split(".");
    const hostGuess = hostParts.length >= 2 ? hostParts[0] : "";
    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 4000);
    return {
      url: location.href,
      title: document.title || "",
      h1,
      siteName: metaSite,
      hostGuess,
      snippet: bodyText,
    };
  }

  function insertCoverLetter(text) {
    injectStyles();
    const candidates = Array.from(document.querySelectorAll("textarea")).filter(isVisible);
    const ranked = candidates
      .map((el) => {
        const t = getFieldText(el);
        let score = 0;
        if (/cover\s*letter/.test(t)) score += 10;
        if (/why (should we|do you want|this role|join|hire)|motivation|note to hiring|message|additional info/.test(t)) score += 6;
        if (el.value.trim() === "") score += 2;
        return { el, score, label: cleanLabelForReport(el) };
      })
      .sort((a, b) => b.score - a.score);

    if (!ranked.length) return { inserted: false };
    const pick = ranked[0];
    setNativeValue(pick.el, text);
    pick.el.setAttribute(FILLED_ATTR, "1");
    pick.el.scrollIntoView({ behavior: "smooth", block: "center" });
    return { inserted: true, label: pick.label };
  }

  function cleanLabelForReport(el) {
    const container = el.closest(".hs-form-field, [role='listitem'], .form-group, .field");
    if (container) {
      const lbl = container.querySelector("label, [role='heading'], legend");
      if (lbl) {
        const text = (lbl.innerText || lbl.textContent || "").replace(/\s+/g, " ").trim();
        if (text) return text.slice(0, 70);
      }
    }
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("name") ||
      el.id ||
      (el.type === "file" ? "File upload" : "Field")
    ).slice(0, 70);
  }

  function fillPage(profile) {
    injectStyles();
    clearHighlights();

    const filled = [];
    const missing = [];
    const fileUploads = [];
    const seenRadioGroups = new Set();

    const controls = queryAllDeep(document, "input, textarea, select").filter(isVisible);

    for (const el of controls) {
      const rootNode = el.getRootNode && el.getRootNode();
      if (rootNode && rootNode !== document) injectStyles(rootNode);
      const type = (el.type || "").toLowerCase();
      if (["submit", "button", "reset", "image", "search"].includes(type)) {
        if (!(type === "search" && /location|city|country|state|qualification|notice/.test(getFieldText(el)))) {
          continue;
        }
      }

      const labelText = getFieldText(el);
      const reportName = cleanLabelForReport(el);

      if (type === "file") {
        el.setAttribute(FILE_ATTR, "1");
        fileUploads.push({ label: reportName, required: isRequiredField(el) });
        continue;
      }

      if (type === "radio") {
        const groupKey = el.name || cleanLabelForReport(el);
        if (seenRadioGroups.has(groupKey)) continue;
        seenRadioGroups.add(groupKey);
        const group = el.name ? Array.from(document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)) : [el];
        const anyChecked = group.some((r) => r.checked);
        if (!anyChecked && isRequiredField(el)) {
          el.closest(".hs-form-field, [role='listitem'], .form-group, .field")?.setAttribute(MISSING_ATTR, "1");
          missing.push(reportName);
        }
        continue;
      }

      if (type === "checkbox") {
        if (/consent|privacy|agree|terms|personal information/.test(labelText)) {
          if (!el.checked) {
            el.click();
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
          el.setAttribute(FILLED_ATTR, "1");
          filled.push(reportName);
        } else if (isRequiredField(el) && !el.checked) {
          el.setAttribute(MISSING_ATTR, "1");
          missing.push(reportName);
        }
        continue;
      }

      if (el.tagName === "SELECT") {
        const candidates = resolveValue(labelText, el, profile);
        const current = el.options[el.selectedIndex];
        const hasRealValue = current && current.value !== "" && !/please select|select an option|^choose$/i.test(current.text.trim());

        if (Array.isArray(candidates)) {
          const opt = matchSelectOption(el, candidates);
          if (opt) {
            el.value = opt.value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.setAttribute(FILLED_ATTR, "1");
            filled.push(`${reportName} -> ${opt.text.trim()}`);
            continue;
          }
        }
        if (!hasRealValue && isRequiredField(el)) {
          el.setAttribute(MISSING_ATTR, "1");
          missing.push(reportName);
        }
        continue;
      }

      // Text / email / tel / url / number / textarea
      const existing = (el.value || "").trim();
      const val = resolveValue(labelText, el, profile);
      if (val && typeof val === "string") {
        setNativeValue(el, val);
        el.setAttribute(FILLED_ATTR, "1");
        filled.push(reportName);
      } else if (!existing && isRequiredField(el)) {
        el.setAttribute(MISSING_ATTR, "1");
        missing.push(reportName);
      }
    }

    // Handle Google Forms ARIA listboxes/radios that aren't native <select>
    document.querySelectorAll("[role='listitem']").forEach((item) => {
      const heading = item.querySelector("[role='heading']");
      if (!heading) return;
      const qText = (heading.innerText || "").trim();
      const isReq = /\*/.test(qText);
      const hasNative = item.querySelector("input:not([type='hidden']), textarea, select");
      if (hasNative) return;
      const radioChecked = item.querySelector("[role='radio'][aria-checked='true'], [role='checkbox'][aria-checked='true']");
      const listbox = item.querySelector("[role='listbox']");
      if (isReq && !radioChecked && !listbox?.querySelector("[aria-selected='true']")) {
        item.setAttribute(MISSING_ATTR, "1");
        missing.push(qText.slice(0, 70));
      }
    });

    return {
      frameUrl: location.href,
      filledCount: filled.length,
      filled,
      missing,
      fileUploads,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "JAF_FILL") {
      const profile = msg.profile || window.JOB_AUTOFILL_DEFAULT_PROFILE;
      const result = fillPage(profile);
      sendResponse(result);
    } else if (msg?.type === "JAF_CLEAR") {
      clearHighlights();
      sendResponse({ ok: true });
    } else if (msg?.type === "JAF_FOCUS_MISSING") {
      const el = queryAllDeep(document, `[${MISSING_ATTR}="1"], [${FILE_ATTR}="1"]`)[0];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (el.focus) el.focus();
        sendResponse({ focused: true });
      } else {
        sendResponse({ focused: false });
      }
    } else if (msg?.type === "JAF_GET_PAGE_INFO") {
      sendResponse(extractPageInfo());
    } else if (msg?.type === "JAF_INSERT_CL") {
      sendResponse(insertCoverLetter(msg.text || ""));
    }
    return false;
  });
})();
