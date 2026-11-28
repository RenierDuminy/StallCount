import AppRoutes from "./AppRoutes";
import { AuthProvider } from "./context/AuthContext";
import PushSubscriptionSync from "./components/PushSubscriptionSync";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { Analytics } from "@vercel/analytics/react";

export default function App() {
  return (
    <AuthProvider>
      {/* ConnectionBanner is rendered first inside the router (AppRoutes.jsx),
          so it knows which page it is on. */}
      <PushSubscriptionSync />
      <AppRoutes />
      <SpeedInsights />
      <Analytics />
    </AuthProvider>
  );
}
