import { NostrKind } from '#src/lib/nostr/client.ts';
import { createOutboundMessageReplayRuntime } from '#src/stores/nostr/outboundMessageReplayRuntime.ts';
import type { Chat, MessageRelayStatus } from '#src/types/chat.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const serviceMocks = vi.hoisted(() => ({
  chatDataService: {
    getMessageByEventId: vi.fn(),
    init: vi.fn(),
  },
  nostrEventDataService: {
    init: vi.fn(),
    listEventsByDirection: vi.fn(),
    getEventsByIds: vi.fn(),
  },
}));

vi.mock('#src/services/chatDataService.ts', () => ({
  chatDataService: serviceMocks.chatDataService,
}));

vi.mock('#src/services/nostrEventDataService.ts', () => ({
  nostrEventDataService: serviceMocks.nostrEventDataService,
}));

function makeRelayStatus(
  overrides: Partial<MessageRelayStatus> & Pick<MessageRelayStatus, 'relay_url'>,
): MessageRelayStatus {
  return {
    relay_url: overrides.relay_url,
    direction: overrides.direction ?? 'outbound',
    scope: overrides.scope ?? 'recipient',
    status: overrides.status ?? 'failed',
    updated_at: overrides.updated_at ?? '2026-01-01T00:00:00.000Z',
    ...(overrides.detail ? { detail: overrides.detail } : {}),
    ...(overrides.retry_after ? { retry_after: overrides.retry_after } : {}),
  };
}

describe('outboundMessageReplayRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      onLine: true,
    });
    serviceMocks.chatDataService.init.mockResolvedValue(undefined);
    serviceMocks.chatDataService.getMessageByEventId.mockResolvedValue({
      id: 7,
    });
    serviceMocks.nostrEventDataService.init.mockResolvedValue(undefined);
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([]);
    serviceMocks.nostrEventDataService.getEventsByIds.mockResolvedValue(new Map());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('skips policy refusals and persisted rate-limit deadlines while retrying reachable alternatives', async () => {
    const retryDirectMessageRelay = vi.fn().mockResolvedValue(undefined);
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([
      {
        direction: 'out',
        event: { id: 'event-1', kind: NostrKind.PrivateDirectMessage },
        relay_statuses: [
          makeRelayStatus({ relay_url: 'wss://blocked/', detail: 'blocked: not in web of trust' }),
          makeRelayStatus({ relay_url: 'wss://restricted/', detail: 'restricted: sign up first' }),
          makeRelayStatus({ relay_url: 'wss://refused/', detail: 'relay-rejected: no thanks' }),
          makeRelayStatus({
            relay_url: 'wss://limited/',
            detail: 'rate-limited: slow down',
            retry_after: new Date(Date.now() + 120000).toISOString(),
          }),
          makeRelayStatus({ relay_url: 'wss://offline/', detail: 'Relay is not connected.' }),
        ],
      },
    ]);
    const runtime = createOutboundMessageReplayRuntime({
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(false),
      retryGroupEpochTicketRelay: vi.fn(),
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay,
    });
    await runtime.runOutboundMessageReplay('startup');
    expect(retryDirectMessageRelay).toHaveBeenCalledTimes(1);
    expect(retryDirectMessageRelay).toHaveBeenCalledWith(7, 'wss://offline/', 'recipient', {
      trigger: 'outbox:startup',
    });
    runtime.resetOutboundMessageReplayRuntimeState();
    vi.setSystemTime(Date.now() + 120001);
    retryDirectMessageRelay.mockClear();
    await runtime.runOutboundMessageReplay('startup');
    expect(retryDirectMessageRelay).toHaveBeenCalledWith(7, 'wss://limited/', 'recipient', {
      trigger: 'outbox:startup',
    });
    expect(retryDirectMessageRelay).toHaveBeenCalledTimes(2);
    runtime.resetOutboundMessageReplayRuntimeState();
  });

  it('retries persisted pending and failed DM relay targets', async () => {
    const retryDirectMessageRelay = vi.fn().mockResolvedValue(undefined);
    const logMessageRelayDiagnostics = vi.fn();
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([
      {
        direction: 'out',
        event: {
          id: 'event-1',
          kind: NostrKind.PrivateDirectMessage,
        },
        relay_statuses: [
          makeRelayStatus({
            relay_url: 'wss://relay-pending',
            status: 'pending',
            scope: 'recipient',
          }),
          makeRelayStatus({
            relay_url: 'wss://relay-failed',
            status: 'failed',
            scope: 'self',
          }),
          makeRelayStatus({
            relay_url: 'wss://relay-published',
            status: 'published',
            scope: 'recipient',
          }),
        ],
      },
      {
        direction: 'out',
        event: {
          id: 'event-2',
          kind: NostrKind.Reaction,
        },
        relay_statuses: [
          makeRelayStatus({
            relay_url: 'wss://relay-reaction',
            status: 'failed',
            scope: 'recipient',
          }),
        ],
      },
    ]);

    const runtime = createOutboundMessageReplayRuntime({
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(false),
      retryGroupEpochTicketRelay: vi.fn(),
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics,
      retryDirectMessageRelay,
    });

    await runtime.runOutboundMessageReplay('startup');
    runtime.resetOutboundMessageReplayRuntimeState();

    expect(serviceMocks.nostrEventDataService.listEventsByDirection).toHaveBeenCalledWith('out');
    expect(retryDirectMessageRelay).toHaveBeenNthCalledWith(
      1,
      7,
      'wss://relay-pending',
      'recipient',
      { trigger: 'outbox:startup' },
    );
    expect(retryDirectMessageRelay).toHaveBeenNthCalledWith(2, 7, 'wss://relay-failed', 'self', {
      trigger: 'outbox:startup',
    });
    expect(retryDirectMessageRelay).toHaveBeenCalledTimes(2);
    expect(logMessageRelayDiagnostics).toHaveBeenCalledWith(
      'outbox-retry-start',
      expect.objectContaining({
        reason: 'startup',
        messageId: 7,
        eventId: 'event-1',
      }),
    );
    expect(logMessageRelayDiagnostics).toHaveBeenCalledWith(
      'outbox-replay-complete',
      expect.objectContaining({
        reason: 'startup',
        attemptedRelayCount: 2,
        replayedEventCount: 1,
      }),
    );
  });

  it('respects cooldown for periodic, startup and browser-online triggers', async () => {
    const retryDirectMessageRelay = vi.fn().mockResolvedValue(undefined);
    const logMessageRelayDiagnostics = vi.fn();
    const relayStatus = makeRelayStatus({
      relay_url: 'wss://relay-failed',
      status: 'failed',
      scope: 'recipient',
      updated_at: new Date().toISOString(),
    });
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([
      {
        direction: 'out',
        event: {
          id: 'event-1',
          kind: NostrKind.PrivateDirectMessage,
        },
        relay_statuses: [relayStatus],
      },
    ]);

    const runtime = createOutboundMessageReplayRuntime({
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(false),
      retryGroupEpochTicketRelay: vi.fn(),
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics,
      retryDirectMessageRelay,
    });

    await runtime.runOutboundMessageReplay('periodic-sweep');
    expect(retryDirectMessageRelay).not.toHaveBeenCalled();

    await runtime.startOutboundMessageReplay();
    const addEventListenerMock = vi.mocked(window.addEventListener);
    const onlineHandler = addEventListenerMock.mock.calls.find(
      ([eventName]) => eventName === 'online',
    )?.[1] as (() => void) | undefined;
    expect(onlineHandler).toBeTypeOf('function');

    onlineHandler?.();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.runAllTicks();
    runtime.resetOutboundMessageReplayRuntimeState();

    expect(retryDirectMessageRelay).not.toHaveBeenCalled();
    expect(window.removeEventListener).toHaveBeenCalledWith('online', onlineHandler);
  });
  it('coalesces startup, healing and relay notifications and retries only the connected relay', async () => {
    const retry = vi.fn(async () => {});
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([
      {
        direction: 'out',
        event: { id: 'event-1', kind: NostrKind.PrivateDirectMessage },
        relay_statuses: [
          makeRelayStatus({ relay_url: 'wss://connected.test/' }),
          makeRelayStatus({ relay_url: 'wss://unrelated.test/' }),
        ],
      },
    ]);
    const runtime = createOutboundMessageReplayRuntime({
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(false),
      retryGroupEpochTicketRelay: vi.fn(),
      getLoggedInPublicKeyHex: () => 'a'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: retry,
    });
    await runtime.startOutboundMessageReplay();
    runtime.notifyRelayConnected('wss://connected.test');
    runtime.notifyRelayConnected('wss://connected.test/');
    runtime.queueOutboundMessageReplay('reconnect-healing', 1500);
    await vi.advanceTimersByTimeAsync(1100);
    expect(serviceMocks.nostrEventDataService.listEventsByDirection).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledWith(7, 'wss://connected.test/', 'recipient', {
      trigger: 'outbox:relay-connected',
    });
    runtime.notifyRelayConnected('wss://connected.test/');
    await vi.advanceTimersByTimeAsync(1100);
    expect(retry).toHaveBeenCalledTimes(1);
    runtime.resetOutboundMessageReplayRuntimeState();
  });

  it('joins concurrent replay operations and an empty outbox produces no publication', async () => {
    const retry = vi.fn(async () => {});
    const runtime = createOutboundMessageReplayRuntime({
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(false),
      retryGroupEpochTicketRelay: vi.fn(),
      getLoggedInPublicKeyHex: () => 'a'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: retry,
    });
    await Promise.all([
      runtime.runOutboundMessageReplay('startup'),
      runtime.runOutboundMessageReplay('reconnect-healing'),
      runtime.runOutboundMessageReplay('relay-connected'),
    ]);
    expect(serviceMocks.nostrEventDataService.listEventsByDirection).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    runtime.resetOutboundMessageReplayRuntimeState();
  });
  it('applies the message refusal, cooldown and reconnect policy to current tickets', async () => {
    const retryTicket = vi.fn().mockResolvedValue(undefined);
    const canRetry = vi.fn(async (event) => event.id === 'current');
    const statuses = [
      makeRelayStatus({ relay_url: 'wss://offline/', detail: 'offline' }),
      makeRelayStatus({ relay_url: 'wss://blocked/', detail: 'relay-rejected: no' }),
      makeRelayStatus({
        relay_url: 'wss://limited/',
        detail: 'rate-limited: wait',
        retry_after: new Date(Date.now() + 120000).toISOString(),
      }),
      makeRelayStatus({ relay_url: 'wss://published/', status: 'published' }),
    ];
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue(
      ['old', 'current'].map((id) => ({
        direction: 'out',
        event: { kind: 1014, id },
        relay_statuses: statuses,
      })),
    );
    const runtime = createOutboundMessageReplayRuntime({
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: vi.fn(),
      canRetryGroupEpochTicket: canRetry,
      retryGroupEpochTicketRelay: retryTicket,
    });
    await runtime.runOutboundMessageReplay('startup');
    await runtime.runOutboundMessageReplay('browser-online');
    expect(retryTicket).toHaveBeenCalledTimes(1);
    expect(retryTicket).toHaveBeenCalledWith('current', 'wss://offline/', {
      trigger: 'outbox:startup',
    });
    runtime.resetOutboundMessageReplayRuntimeState();
    vi.setSystemTime(Date.now() + 120001);
    runtime.notifyRelayConnected('wss://limited/');
    await runtime.runOutboundMessageReplay('relay-connected');
    expect(retryTicket).toHaveBeenCalledTimes(2);
    expect(retryTicket).toHaveBeenLastCalledWith('current', 'wss://limited/', {
      trigger: 'outbox:relay-connected',
    });
    expect(serviceMocks.chatDataService.getMessageByEventId).not.toHaveBeenCalled();
    runtime.resetOutboundMessageReplayRuntimeState();
  });

  it('shares the six-target budget between messages and tickets', async () => {
    const retryMessage = vi.fn().mockResolvedValue(undefined),
      retryTicket = vi.fn().mockResolvedValue(undefined);
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({
        direction: 'out',
        event: { id: `event-${i}`, kind: i % 2 ? 1014 : 14 },
        relay_statuses: [makeRelayStatus({ relay_url: 'wss://relay/' })],
      })),
    );
    const runtime = createOutboundMessageReplayRuntime({
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: retryMessage,
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(true),
      retryGroupEpochTicketRelay: retryTicket,
    });
    await runtime.runOutboundMessageReplay('periodic-sweep');
    expect(retryMessage).toHaveBeenCalledTimes(3);
    expect(retryTicket).toHaveBeenCalledTimes(3);
    runtime.resetOutboundMessageReplayRuntimeState();
  });

  it('stops a previous account sweep after a reset during ticket validation', async () => {
    const retryTicket = vi.fn();
    serviceMocks.nostrEventDataService.listEventsByDirection.mockResolvedValue([
      {
        direction: 'out',
        event: { kind: 1014, id: 'current' },
        relay_statuses: [makeRelayStatus({ relay_url: 'wss://relay/' })],
      },
    ]);
    const runtime = createOutboundMessageReplayRuntime({
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: vi.fn(),
      canRetryGroupEpochTicket: async () => {
        runtime.resetOutboundMessageReplayRuntimeState();
        return true;
      },
      retryGroupEpochTicketRelay: retryTicket,
    });
    await runtime.runOutboundMessageReplay('startup');
    expect(retryTicket).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('queues only the opened group tickets in the background with shared refusal and cooldown checks', async () => {
    const retryTicket = vi.fn().mockResolvedValue(undefined);
    const retryMessage = vi.fn();
    const rows = ['current', 'superseded'].map((id) => ({
      direction: 'out',
      event: { id, kind: 1014 },
      relay_statuses: [
        makeRelayStatus({ relay_url: 'wss://offline/', detail: 'timeout' }),
        makeRelayStatus({ relay_url: 'wss://blocked/', detail: 'blocked: no' }),
        makeRelayStatus({ relay_url: 'wss://published/', status: 'published' }),
        makeRelayStatus({
          relay_url: 'wss://limited/',
          retry_after: new Date(Date.now() + 120000).toISOString(),
        }),
      ],
    }));
    serviceMocks.nostrEventDataService.getEventsByIds.mockResolvedValue(
      new Map(rows.map((row) => [row.event.id, row])),
    );
    const runtime = createOutboundMessageReplayRuntime({
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: retryMessage,
      canRetryGroupEpochTicket: vi.fn(async (event) => event.id === 'current'),
      retryGroupEpochTicketRelay: retryTicket,
    });
    const chat = {
      type: 'group',
      meta: {
        group_member_ticket_deliveries: [
          { event_id: 'old', epoch_number: 2 },
          { event_id: 'current', epoch_number: 3 },
          { event_id: 'superseded', epoch_number: 3 },
        ],
      },
    } as Chat;
    runtime.notifyGroupOpened(chat);
    runtime.notifyGroupOpened(chat);
    expect(serviceMocks.nostrEventDataService.getEventsByIds).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(serviceMocks.nostrEventDataService.getEventsByIds).toHaveBeenCalledExactlyOnceWith([
      'current',
      'superseded',
    ]);
    expect(retryTicket).toHaveBeenCalledExactlyOnceWith('current', 'wss://offline/', {
      trigger: 'outbox:group-opened',
    });
    runtime.notifyGroupOpened(chat);
    await vi.advanceTimersByTimeAsync(1500);
    expect(retryTicket).toHaveBeenCalledTimes(1);
    expect(retryMessage).not.toHaveBeenCalled();
    expect(serviceMocks.nostrEventDataService.listEventsByDirection).not.toHaveBeenCalled();
    expect(serviceMocks.chatDataService.getMessageByEventId).not.toHaveBeenCalled();
    runtime.resetOutboundMessageReplayRuntimeState();
  });

  it('bounds opened-group ticket reads and retries, and discards queued work on account reset', async () => {
    const retryTicket = vi.fn().mockResolvedValue(undefined);
    serviceMocks.nostrEventDataService.getEventsByIds.mockImplementation(
      async (ids: string[]) =>
        new Map(
          ids.map((id) => [
            id,
            {
              direction: 'out',
              event: { id, kind: 1014 },
              relay_statuses: [makeRelayStatus({ relay_url: 'wss://offline/' })],
            },
          ]),
        ),
    );
    const runtime = createOutboundMessageReplayRuntime({
      getLoggedInPublicKeyHex: () => 'f'.repeat(64),
      logMessageRelayDiagnostics: vi.fn(),
      retryDirectMessageRelay: vi.fn(),
      canRetryGroupEpochTicket: vi.fn().mockResolvedValue(true),
      retryGroupEpochTicketRelay: retryTicket,
    });
    const chat = {
      type: 'group',
      meta: {
        group_member_ticket_deliveries: Array.from({ length: 120 }, (_, i) => ({
          event_id: `ticket-${i}`,
          epoch_number: 3,
        })),
      },
    } as Chat;
    runtime.notifyGroupOpened(chat);
    await vi.advanceTimersByTimeAsync(1500);
    expect(serviceMocks.nostrEventDataService.getEventsByIds).toHaveBeenCalledTimes(1);
    expect(serviceMocks.nostrEventDataService.getEventsByIds.mock.calls[0][0]).toHaveLength(50);
    expect(retryTicket).toHaveBeenCalledTimes(6);
    runtime.notifyGroupOpened(chat);
    runtime.resetOutboundMessageReplayRuntimeState();
    await vi.advanceTimersByTimeAsync(20000);
    expect(retryTicket).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
  });

});
