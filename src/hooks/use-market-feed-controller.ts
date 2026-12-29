import { useCallback, useEffect, useRef } from "react";
import type { DerivTickClient } from "../core/deriv-feed";

/**
 * Owns the single public market-feed client for the mounted app.
 * Replacing or disconnecting a client clears ownership before calling
 * disconnect(), so stale callbacks cannot be mistaken for the active client.
 */
export function useMarketFeedController() {
  const clientRef = useRef<DerivTickClient | null>(null);

  const disconnectFeed = useCallback(() => {
    const current = clientRef.current;
    clientRef.current = null;
    current?.disconnect();
  }, []);

  const ownClient = useCallback((client: DerivTickClient) => {
    if (clientRef.current && clientRef.current !== client) {
      const previous = clientRef.current;
      clientRef.current = null;
      previous.disconnect();
    }
    clientRef.current = client;
  }, []);

  useEffect(() => disconnectFeed, [disconnectFeed]);

  return { clientRef, ownClient, disconnectFeed };
}
