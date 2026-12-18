import "./i18n/initializeI18n";
import "@fontsource-variable/inter";
import "./index.css";

import { GTProvider, setLocale } from "gt-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { MeetingPage } from "./components/forge/MeetingPage";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./i18n/locales";

// The public meeting has no workspace settings, router, or pairing session.
async function openMeeting() {
  const { catalogLocale } = resolveWebLocaleSelection("system", navigator.languages);
  try {
    await setLocale(catalogLocale);
    document.documentElement.lang = catalogLocale;
  } catch {
    await setLocale(DEFAULT_LOCALE);
  }
  const root = document.getElementById("root");
  if (!root) return;
  createRoot(root).render(
    <StrictMode>
      <GTProvider>
        <MeetingPage />
      </GTProvider>
    </StrictMode>,
  );
}

void openMeeting();
