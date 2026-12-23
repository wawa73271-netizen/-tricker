import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DerivTickClient, type DerivTick, type FeedStatus } from "./deriv-feed";

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  send = vi.fn();

  constructor() {
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({} as Event);
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }

  receiveRaw(data: string) {
    this.onmessage?.({ data } as MessageEvent<string>);
  }

  closeFromServer() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }
}

describe("DerivTickClient recovery", () => {
  let statuses: Array<{ status: FeedStatus; message?: string }>;
  let history: DerivTick[][];
  let ticks: DerivTick[];
  let client: DerivTickClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    statuses = [];
    history = [];
    ticks = [];
    client = new DerivTickClient(
      "R_75",
      tick => ticks.push(tick),
      (status, message) => statuses.push({ status, message }),
      1_000,
      snapshot => history.push(snapshot),
    );
  });

  afterEach(() => {
    client.disconnect();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reconnects after a server error instead of stopping permanently", () => {
    client.connect();
    MockWebSocket.instances[0].open();
    MockWebSocket.instances[0].receive({ error: { message: "Temporary provider error" } });

    expect(statuses.at(-1)?.status).toBe("RECONNECTING");
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("retries malformed provider messages", () => {
    client.connect();
    const socket = MockWebSocket.instances[0];
    socket.open();
    socket.receiveRaw("{");

    expect(statuses.at(-1)?.status).toBe("RECONNECTING");
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("retries stalled connection and history phases", () => {
    client.connect();
    vi.advanceTimersByTime(11_000);
    expect(MockWebSocket.instances).toHaveLength(2);

    MockWebSocket.instances[1].open();
    vi.advanceTimersByTime(17_000);
    expect(MockWebSocket.instances).toHaveLength(3);
  });

  it("reconnects when ticks stop arriving after history loads", () => {
    client.connect();
    const socket = MockWebSocket.instances[0];
    socket.open();
    socket.receive({ history: { prices: ["1.23"], times: [1] }, pip_size: 2 });
    expect(statuses.at(-1)?.status).toBe("CONNECTED");

    vi.advanceTimersByTime(46_000);
    expect(statuses.at(-1)?.status).toBe("RECONNECTING");
    vi.advanceTimersByTime(1_000);
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it("seeds history before delivering ticks received during resync", () => {
    client.connect();
    const socket = MockWebSocket.instances[0];
    socket.open();
    socket.receive({ tick: { symbol: "R_75", quote: "1.20", epoch: 0 } });
    socket.receive({ tick: { symbol: "R_75", quote: "1.25", epoch: 2 } });
    socket.receive({ history: { prices: ["1.23"], times: [1] }, pip_size: 2 });

    expect(history[0]).toEqual([{ symbol: "R_75", quote: "1.23", epoch: 1 }]);
    expect(ticks).toEqual([{ symbol: "R_75", quote: "1.25", epoch: 2 }]);
  });

  it("cancels retries when explicitly disconnected", () => {
    client.connect();
    MockWebSocket.instances[0].closeFromServer();
    client.disconnect();
    vi.advanceTimersByTime(60_000);

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(statuses.at(-1)?.status).toBe("DISCONNECTED");
  });
});
