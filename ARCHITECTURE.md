# Architecture & Workflow - Job Form Autofill Assistant (v2.0.0)

Job Form Autofill Assistant is a **100% local, zero-backend, Manifest V3 Chrome extension**. No CV data, form answers, or cover letters ever leave the user's browser.

---

## 1. High-Level Component Architecture

```mermaid
flowchart TB
  subgraph User["User & Browser UI"]
    ExtIcon["Chrome Toolbar Icon"]
    Popup["Popup UI<br/>(popup.html / popup.css / popup.js)"]
    Tabs["4 Tabs:<br/>Autofill | Cover Letter | Quick Copy | Profile"]
  end

  subgraph LocalCore["Local Extension Modules (Zero Network Calls)"]
    Profile["profile.js<br/>Blank Shareable Schema"]
    Parser["cv_parser.js<br/>Offline PDF / DOCX / TXT Extractor<br/>+ Structured Field Parser"]
    Storage[("chrome.storage.local<br/>User Profile + Custom Fields")]
    CLGen["Cover Letter Engine (in popup.js)<br/>Track Detection + Gap Transparency<br/>+ Executive A4 Print HTML"]
  end

  subgraph TargetPage["Active Job Application Tab (all_frames: true)"]
    Content["content.js<br/>Recursive Shadow DOM Walker<br/>(queryAllDeep / closestDeep)"]
    Frames["Standard Forms, HubSpot/ATS Iframes,<br/>Google Forms & SmartRecruiters (<spl-*>)"]
    PrintWin["Browser Print Preview<br/>(1-Page A4 Save as PDF)"]
  end

  ExtIcon --> Popup --> Tabs
  Tabs -- "Upload CV / Paste Text" --> Parser
  Parser -- "Extracted Fields" --> Storage
  Profile -- "Blank Defaults" --> Storage
  Storage --> Popup
  Tabs -- "Generate Letter" --> CLGen
  CLGen -- "Save PDF" --> PrintWin
  CLGen -- "Insert in Form" --> Content
  Tabs -- "Fill Form Now / Jump / Clear" --> Content
  Content -- "Native Setters + composed:true" --> Frames
  Frames -- "Filled / Missing / File Upload Report" --> Popup
```

---

## 2. End-to-End User Workflow

```mermaid
flowchart LR
  A["1. Install Extension<br/>Load unpacked v2.0.0"] --> B["2. Upload Own CV<br/>PDF / DOCX / TXT / MD<br/>or Paste Text"]
  B --> C["3. Local Extraction<br/>cv_parser.js saves profile<br/>in chrome.storage.local"]
  C --> D["4. Open Any Job Form<br/>Company Site, Google Form,<br/>HubSpot, SmartRecruiters"]
  D --> E["5. Click Fill Form Now<br/>Green = Filled<br/>Blue = Upload CV<br/>Amber = Review Missing"]
  E --> F{"Need Cover Letter?"}
  F -- "Yes" --> G["Auto-detect Page -> Generate<br/>(Honest Gap Paragraph)<br/>Copy / Insert / Save A4 PDF"]
  F -- "No" --> H["Attach CV PDF & Review<br/>Highlighted Fields"]
  G --> H
  H --> I["User Clicks Submit<br/>(Extension Never Auto-Submits)"]
```

---

## 3. Offline CV Extraction Pipeline (`cv_parser.js`)

Runs strictly inside the browser (MV3 CSP-safe, zero CDNs, zero external libraries):

```mermaid
flowchart TD
  In["Uploaded File (.pdf / .docx / .txt / .md)"] --> Branch{File Type}
  Branch -- ".txt / .md" --> Txt["file.text()"]
  Branch -- ".docx" --> Docx["Mini ZIP Reader (EOCD + CD)<br/>DecompressionStream('deflate-raw')<br/>Extract word/document.xml"]
  Branch -- ".pdf" --> Pdf["Stream Scanner<br/>ASCII85Decode + FlateDecode<br/>ToUnicode CMap (bfchar/bfrange)<br/>Baseline-Y BT...ET Grouper"]
  Txt --> Parse["parseCvText(rawText)<br/>Regex + Heading Section Splitter"]
  Docx --> Parse
  Pdf --> Parse
  Parse --> Out["Structured Profile Object<br/>Contact, Links, Education (X/XII/CGPA),<br/>Skills, Experience, Projects, Short Bio"]
```

### Key PDF Techniques
- Supports **MS Word / Google Docs / Canva / LibreOffice / ReportLab** text-based PDFs.
- Decodes **`ASCII85Decode`** and **`FlateDecode`** using native Web Streams (`DecompressionStream`).
- Parses **`ToUnicode` CMaps** (`beginbfchar` / `beginbfrange`) so Identity-H / CID TTF subsets decode accurately to Unicode.
- Groups fragments across separate **`BT ... ET`** blocks by baseline **`Y`** coordinate so hyphenated URLs, `CGPA: 8.2`, and multi-run lines stay intact.
- Surfaces a clear fallback message (plus a paste-text box) when a PDF is a scanned image with no selectable text.

---

## 4. Form Detection & Autofill Engine (`content.js`)

- **Frame coverage:** `all_frames: true` in `manifest.json` + lazy re-injection via `chrome.scripting.executeScript` so forms inside **HubSpot / ATS iframes** and tabs opened prior to installing still work.
- **Shadow DOM coverage:** `queryAllDeep(root, selector)` and `closestDeep(el, selector)` walk open `shadowRoot` trees recursively (fixes modern web-component ATS portals like **SmartRecruiters** `<spl-input>`, `<spl-autocomplete>`, `<spl-select>`).
- **Framework-safe mutations:** Uses native `HTMLInputElement.prototype.value` / `HTMLTextAreaElement.prototype.value` setters and dispatches `input`, `change`, and `blur` with `{ bubbles: true, composed: true }`.
- **Priority matching order:**
  1. Ultra-sensitive blocklist (never fills passwords, OTPs, Aadhaar/PAN, bank details, DOB, interview history, or mismatched `Position Apply` dropdowns).
  2. User-defined **Custom Fields** (`Profile -> + Add`).
  3. Optional user-entered fields (only filled when non-empty in the Profile tab: CTC, Gender, Languages, Travel).
  4. Standard CV fields (`<label>`, `aria-labelledby`, container heading, `placeholder`, `name`, `id`, `autocomplete`).
- **Visual feedback:** Highlights filled fields (`green`), manual CV upload slots (`blue dashed`), and required unfilled fields (`amber`) inside both `document` and Shadow DOM roots.

---

## 5. Tailored Cover Letter Engine (`popup.js`)

- **100% candidate-agnostic:** Pulls solely from the active user's uploaded CV in `chrome.storage.local` (zero hardcoded names, employers, or universities).
- **Page auto-detection:** Reads active tab title, `<h1>`, meta site name, and JD text via `JAF_GET_PAGE_INFO`.
- **Track inference:** Automatically selects **IT / Software**, **AI / ML / Data**, or **HR Operations**.
- **Honest gap transparency:** Compares common JD technologies/tools against the candidate's CV text and includes a concise *"To be transparent, I have not yet worked hands-on with..."* paragraph when genuine gaps appear.
- **Zero em/en dashes, zero placeholders:** Enforced via sanitizer.
- **Executive 1-page A4 print layout:** Renders uppercase bold `#2c3e50` header, muted contact row with clickable blue email & GitHub/LinkedIn links, `1.25pt` navy divider rule, ISO date (`YYYY-MM-DD`), bold `Subject:`, structured body paragraphs, 3 indented `- Label: Value` summary bullets, and bold signature.

---

## 6. File Layout

| File | Responsibility |
| --- | --- |
| `manifest.json` | MV3 manifest (`v2.0.0`), permissions (`activeTab`, `scripting`, `storage`), `all_frames: true` |
| `profile.js` | Person-neutral blank default profile schema (zero hardcoded PII) |
| `cv_parser.js` | Offline PDF / DOCX / TXT / MD extractor + structured CV parser |
| `content.js` | Frame & Shadow DOM form scanner, matcher, highlighter, page extractor, CL inserter |
| `popup.html` / `popup.css` | 4-tab popup UI (`Autofill`, `Cover Letter`, `Quick Copy`, `Profile`) |
| `popup.js` | Storage persistence, custom fields, cover letter generator, A4 PDF print renderer |
| `Job_Form_Autofill_Extension_Guide.pdf` | 4-page beginner-friendly illustrated setup & usage manual |
| `ARCHITECTURE.md` | System architecture, Mermaid diagrams, and pipeline documentation |

---

## 7. Privacy & Safety Guarantees

- **Zero external requests:** No telemetry, no analytics, no remote API calls, no CDN scripts.
- **Zero hardcoded PII:** Repository ships blank defaults; each user loads their own CV locally.
- **Zero auto-submit:** Always stops so the user reviews highlighted fields, attaches the CV PDF, and submits manually.
- **Zero anti-bot bypass:** Never solves or bypasses CAPTCHAs, logins, or OTP checks.
