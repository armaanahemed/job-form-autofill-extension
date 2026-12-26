# Job Form Autofill Assistant v2.0.0 (Shareable Chrome Extension)

A 100% local, privacy-safe Manifest V3 Chrome extension anyone can use to upload their own CV, autofill job application forms (including HubSpot/ATS iframes and SmartRecruiters Shadow DOM), highlight missing required fields and CV uploads, and generate tailored 1-page executive Cover Letter PDFs. **Zero personal data is hardcoded** and **nothing ever leaves your browser.**

## Quick Download (No Coding Required)
1. Open the **[v2.0.0 Release page](https://github.com/armaanahemed/job-form-autofill-extension/releases/tag/v2.0.0)**.
2. Under **Assets**, download both files:
   - **`Job_Form_Autofill_Extension.zip`** - Extension package (extract before loading in Chrome).
   - **`Job_Form_Autofill_Extension_Guide.pdf`** - Beginner-friendly 4-page illustrated setup & user manual with step-by-step pictures.

## Install in Chrome (3 Steps)
1. Extract `Job_Form_Autofill_Extension.zip` into a permanent folder (do not delete it afterward).
2. Open Chrome and go to `chrome://extensions/` -> turn **Developer mode** ON (top-right).
3. Click **Load unpacked** -> select the extracted folder -> pin **Job Form Autofill Assistant**.

## Workflow Overview

```mermaid
flowchart LR
  A["1. Upload CV<br/>(PDF / DOCX / TXT)"] --> B["2. Offline Extraction<br/>(cv_parser.js -> local storage)"]
  B --> C["3. Open Job Form<br/>(Web / Iframe / Shadow DOM)"]
  C --> D["4. Fill Form Now<br/>Green / Blue / Amber Highlights"]
  D --> E["5. Tailored Cover Letter<br/>(Optional: Copy / Insert / PDF)"]
  E --> F["6. Review, Attach CV<br/>& Click Submit"]
```

For full component diagrams, the offline PDF/DOCX parsing pipeline, Shadow DOM matching logic, and file layout, see **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

## First-Time Setup (For Any Person)
1. Click the extension icon -> open the **Profile** tab.
2. Click **Choose CV File to Extract** and pick your **PDF**, **DOCX**, **TXT**, or **MD** resume (or paste resume text if your PDF is a scanned image).
3. Review the extracted fields, add optional details (Notice Period, Current/Expected CTC, Languages, or any **Custom Field**), and click **Save Profile**.

## Daily Use
- **Autofill tab:** Open any job form -> click **Fill Form Now** -> **Green** = filled, **Blue dashed** = upload CV manually, **Amber** = required field left blank (**Jump to Missing**). Never auto-submits.
- **Cover Letter tab:** Click **Auto-detect Page** -> review Company, Role, Location, and JD -> click **Generate Letter**. Matches a clean executive 1-page layout (uppercase header, clickable blue links, thin divider rule, ISO date, bold subject, honest gap-transparency paragraph, 3 dash highlights, and bold signature). Use **Copy**, **Insert in Form**, or **Save PDF** (1-page A4 print preview).
- **Quick Copy tab:** One-click copy for every CV field and custom field.

## Documentation & Files
- **[ARCHITECTURE.md](./ARCHITECTURE.md)** - Architecture diagram, workflow diagram, offline PDF/DOCX extraction pipeline, and safety model.
- **[Job_Form_Autofill_Extension_Guide.pdf](./Job_Form_Autofill_Extension_Guide.pdf)** - Illustrated 4-page setup & user guide.
