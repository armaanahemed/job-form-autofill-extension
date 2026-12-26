// Clean, person-neutral defaults so this extension can be safely shared with anyone.
// Upload your own PDF / DOCX / TXT CV in the "Profile" tab to populate all fields locally
// (stored only in your browser's chrome.storage.local - never sent anywhere).
window.JOB_AUTOFILL_DEFAULT_PROFILE = {
  // Contact & Location
  full_name: "",
  first_name: "",
  last_name: "",
  email: "",
  phone: "",
  phone_full: "",
  country: "",
  state: "",
  city: "",
  location: "",
  linkedin: "",
  github: "",
  portfolio: "",

  // Education
  degree: "",
  university: "",
  cgpa: "",
  graduation_year: "",
  education_duration: "",
  class_12: "",
  class_12_percent: "",
  class_10: "",
  class_10_percent: "",

  // Experience & Preferences
  total_experience: "",
  current_company: "",
  current_title: "",
  current_duration: "",
  notice_period: "",
  notice_period_text: "",
  willing_to_relocate: "",
  employment_type: "Full-time",
  source: "LinkedIn",
  current_ctc: "",
  expected_ctc: "",
  languages_known: "",
  open_to_travel: "",
  gender: "",

  // Skills & Platforms
  languages_programming: "",
  web_skills: "",
  databases: "",
  research_focus: "",
  tools_platforms: "",
  hr_platforms: "",
  primary_skills: "",
  secondary_skills: "",
  all_skills: "",

  // Full CV Sections
  experience_summary: "",
  experience_1: "",
  experience_2: "",
  research_projects: "",
  technical_projects: "",
  extracurriculars: "",
  short_bio: "",
  raw_cv_text: "",

  // User-added extra key/value inputs: [{ label: "...", value: "..." }]
  custom_fields: []
};
