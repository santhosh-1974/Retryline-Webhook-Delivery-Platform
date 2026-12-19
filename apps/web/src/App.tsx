import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom';
import { AccountPage, AppsPage } from './pages/AppsPage.js';
import { LoginPage, SignupPage } from './pages/AuthPages.js';
import { DeliveriesPage, DeliveryDetailPage } from './pages/DeliveriesPages.js';
import { EndpointDetailPage, EndpointsPage } from './pages/EndpointsPages.js';
import { EventDetailPage, EventsPage } from './pages/EventsPages.js';
import { KeysPage, SettingsPage } from './pages/KeysAndSettingsPages.js';
import { OverviewPage } from './pages/OverviewPage.js';
import {
  DocsPage,
  LandingPage,
  NotFoundPage,
  PrivacyPage,
  TermsPage,
} from './pages/PublicPages.js';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/docs" element={<DocsPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/app" element={<AppsPage />} />
      <Route path="/account" element={<AccountPage />} />
      <Route path="/app/:id" element={<OverviewPage />} />
      <Route path="/app/:id/endpoints" element={<EndpointsPage />} />
      <Route path="/app/:id/endpoints/:eid" element={<EndpointDetailPage />} />
      <Route path="/app/:id/events" element={<EventsPage />} />
      <Route path="/app/:id/events/:vid" element={<EventDetailPage />} />
      <Route path="/app/:id/deliveries" element={<DeliveriesPage />} />
      <Route path="/app/:id/deliveries/:did" element={<DeliveryDetailPage />} />
      <Route path="/app/:id/keys" element={<KeysPage />} />
      <Route path="/app/:id/settings" element={<SettingsPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export function App({ initialEntries }: { initialEntries?: string[] }) {
  if (initialEntries) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <AppRoutes />
      </MemoryRouter>
    );
  }
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
