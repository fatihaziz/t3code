import "@fontsource-variable/inter";
import "./index.css";
import { createRoot } from "react-dom/client";
import { GuestPage } from "./components/guest/GuestPage";
import { SharedTooltipProvider } from "./components/ui/shared-tooltip";
import { refreshTheme } from "./hooks/useTheme";
import { I18nProvider } from "./i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "./i18n/runtime";

const root = document.getElementById("guest");
if (root) {
  refreshTheme();
  startI18n();
  void whenLocaleReady().then(() =>
    createRoot(root).render(
      <I18nProvider>
        <SharedTooltipProvider>
          <GuestPage />
        </SharedTooltipProvider>
      </I18nProvider>,
    ),
  );
}
