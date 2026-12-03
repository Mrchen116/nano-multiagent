import { PropsWithChildren, useCallback, useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { withAuthRequestTimeout } from "./auth-api";
import { AuthRecoveryScreen } from "./auth-recovery-screen";
import { currentUser } from "./member-api";
import { accountEnabled, useAuthStore } from "./auth-store";

/** Verify this tab against the server before mounting any company cache or transport. */
export function RequireAuth({ children }: PropsWithChildren) {
  const accessToken = useAuthStore(s => s.accessToken);
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s.hydrated);
  const hydrationError = useAuthStore(s => s.hydrationError);
  const sessionMode = useAuthStore(s => s.sessionMode);
  const verifiedAt = useAuthStore(s => s.verifiedAt);
  const [verified, setVerified] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const userId = user?.id;
  const retryHydrate = useCallback(() => {
    void useAuthStore.getState().hydrate();
  }, []);
  const retryVerify = useCallback(() => {
    setAttempt(x => x + 1);
  }, []);
  useEffect(() => { if (!hydrated) useAuthStore.getState().hydrate(); }, [hydrated]);
  useEffect(() => {
    if (!hydrated || !userId || !accessToken) return;
    let disposed = false;
    setFailed(false);
    // Cookie restoration/login already obtained the current user from the
    // server. Do not immediately add a second serial identity round trip.
    const verifiedAt = useAuthStore.getState().verifiedAt;
    if (verifiedAt !== null && Date.now() - verifiedAt < 5000) {
      setVerified(userId);
      return;
    }
    const alreadyVerified = verifiedAt !== null;
    if (alreadyVerified) {
      setVerified(userId);
    }
    void withAuthRequestTimeout(currentUser).then(snapshot => {
      if (!disposed && useAuthStore.getState().replaceUser(snapshot)) {
        useAuthStore.setState({ verifiedAt: Date.now() });
        setVerified(userId);
      }
    }).catch(() => {
      // Once the shell has been verified online, transient re-check failures must not unmount <App />.
      if (!disposed && !alreadyVerified) setFailed(true);
    });
    return () => { disposed = true; };
  }, [hydrated, userId, accessToken, attempt]);
  if (!hydrated && hydrationError) return <AuthRecoveryScreen onRetry={retryHydrate} />;
  if (!hydrated) return null;
  if (sessionMode === "offline_cached" && user) {
    if (!accountEnabled(user)) return <Navigate to="/membership" replace state={{ from: location.pathname + location.search + location.hash }} />;
    return <>{children}</>;
  }
  if (!accessToken || !user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />;
  if (failed) return <AuthRecoveryScreen onRetry={retryVerify} />;
  // Server-verified transitions (such as offline_cached -> setSession(session, true)) already
  // carry verifiedAt !== null and must keep <App /> mounted without a blank frame before useEffect runs.
  if (verified !== user.id && verifiedAt === null) return null;
  if (!accountEnabled(user)) return <Navigate to="/membership" replace state={{ from: location.pathname + location.search + location.hash }} />;
  return <>{children}</>;
}
