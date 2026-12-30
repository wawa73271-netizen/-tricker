import { useEffect } from "react";
import type { DerivTickClient } from "../core/deriv-feed";

/**
 * App-wide public market-feed ownership. The WebSocket outlives React component
 * remounts; callbacks are rebound to the current App instance without opening
 * a second socket. Explicit market changes still disconnect the old client.
 */
const sharedClientRef: { current: DerivTickClient | null } = { current: null };

function disconnectFeed(): void {
  const current = sharedClientRef.current;
  sharedClientRef.current = null;
  current?.disconnect();
}

function ownClient(client: DerivTickClient): DerivTickClient {
  const current = sharedClientRef.current;
  if (current && current !== client && current.isActiveFor(clientSymbol(client))) {
    current.replaceHandlersFrom(client);
    return current;
  }
  if (current && current !== client) disconnectFeed();
  sharedClientRef.current = client;
  return client;
}

function clientSymbol(client: DerivTickClient): string {
  return client.symbolForOwnership();
}

export function useMarketFeedController() {
  useEffect(() => () => {
    // React StrictMode and future view remounts must not tear down public data.
    // Drop stale component callbacks; the next owner rebinds them in ownClient().
    sharedClientRef.current?.clearHandlers();
  }, []);

  return { clientRef: sharedClientRef, ownClient, disconnectFeed };
}
