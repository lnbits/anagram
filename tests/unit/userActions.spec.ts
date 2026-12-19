import { NostrKind } from '#src/lib/nostr/client.ts';
import { createUserActions, NIP05_LOOKUP_TIMEOUT_MS } from '#src/stores/nostr/userActions.ts';
import type { MessageRelayStatus } from '#src/types/chat.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ndkMocks = vi.hoisted(() => {
  const giftWrap = vi.fn();
  const fromNip05 = vi.fn();
  const groupPubkey = 'a'.repeat(64);

  class MockNDKUser {
    pubkey: string;
    relayUrls?: string[];
    profile?: { name?: string };

    constructor(options: { pubkey: string }) {
      this.pubkey = options.pubkey;
    }

    static fromNip05 = fromNip05;
  }

  class MockNDKPrivateKeySigner {
    pubkey: string;
    privateKey: string;

    constructor(privateKey: string) {
      this.privateKey = privateKey;
      this.pubkey = groupPubkey;
    }

    async user(): Promise<{ pubkey: string }> {
      return {
        pubkey: this.pubkey,
      };
    }
  }

  return {
    groupPubkey,
    MockNDKPrivateKeySigner,
    MockNDKUser,
    fromNip05,
    giftWrap,
  };
});

const serviceMocks = vi.hoisted(() => ({
  chatDataService: {
    getMessageById: vi.fn(),
    getChatByPublicKey: vi.fn(),
    init: vi.fn(),
  },
  contactsService: {
    getContactByPublicKey: vi.fn(),
    init: vi.fn(),
  },
  nostrEventDataService: {
    getEventById: vi.fn(),
    init: vi.fn(),
    upsertEvent: vi.fn(),
  },
}));

vi.mock('#src/lib/nostr/client.ts', async () => {
  const actual = await vi.importActual<typeof import('#src/lib/nostr/client.ts')>(
    '#src/lib/nostr/client.ts',
  );

  return {
    ...actual,
    NostrPrivateKeySigner: ndkMocks.MockNDKPrivateKeySigner,
    NostrUser: ndkMocks.MockNDKUser,
    giftWrap: ndkMocks.giftWrap,
  };
});

vi.mock('#src/services/chatDataService.ts', () => ({
  chatDataService: serviceMocks.chatDataService,
}));

vi.mock('#src/services/contactsService.ts', () => ({
  contactsService: serviceMocks.contactsService,
}));

vi.mock('#src/services/nostrEventDataService.ts', () => ({
  nostrEventDataService: serviceMocks.nostrEventDataService,
}));

function makeRelayStatus(overrides: Partial<MessageRelayStatus> = {}): MessageRelayStatus {
  return {
    relay_url: 'wss://relay.example',
    direction: 'outbound',
    scope: 'recipient',
    status: 'published',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function createDeps() {
  const deps = {
    groupRecovery: {
      exclusive: vi.fn(async (_group: string, action: () => Promise<unknown>) => action()),
      assertCanSend: vi.fn().mockResolvedValue(undefined),
    },
    appendRelayStatusesToGroupMemberTicketEvent: vi.fn().mockResolvedValue(undefined),
    prepareOutgoingPrivateMessage: vi.fn(async () => {}),
    appendRelayStatusesToMessageEvent: vi.fn().mockResolvedValue(undefined),
    buildFailedOutboundRelayStatuses: vi.fn((relayUrls, scope, detail) => {
      return relayUrls.map((relayUrl) =>
        makeRelayStatus({
          relay_url: relayUrl,
          scope,
          status: 'failed',
          detail,
        }),
      );
    }),
    buildPendingOutboundRelayStatuses: vi.fn((relayUrls, scope) => {
      return relayUrls.map((relayUrl) =>
        makeRelayStatus({
          relay_url: relayUrl,
          scope,
          status: 'pending',
        }),
      );
    }),
    createDirectMessageRumorEvent: vi.fn(
      (senderPubkey, recipientPubkey, message, createdAt, replyToEventId) => ({
        id: 'direct-rumor',
        kind: NostrKind.PrivateDirectMessage,
        pubkey: senderPubkey,
        recipientPubkey,
        message,
        created_at: createdAt,
        replyToEventId,
        tags: [],
      }),
    ),
    createEventDeletionRumorEvent: vi.fn(
      (senderPubkey, recipientPubkey, targetEventId, targetKind, createdAt) => ({
        id: 'deletion-rumor',
        kind: NostrKind.EventDeletion,
        pubkey: senderPubkey,
        recipientPubkey,
        targetEventId,
        targetKind,
        created_at: createdAt,
        tags: [],
      }),
    ),
    createReactionRumorEvent: vi.fn(
      (
        senderPubkey,
        recipientPubkey,
        emoji,
        targetEventId,
        targetAuthorPublicKey,
        targetKind,
        createdAt,
      ) => ({
        id: 'reaction-rumor',
        kind: NostrKind.Reaction,
        pubkey: senderPubkey,
        recipientPubkey,
        emoji,
        targetEventId,
        targetAuthorPublicKey,
        targetKind,
        created_at: createdAt,
        tags: [],
      }),
    ),
    createStoredDirectMessageRumorEvent: vi.fn(() => ({
      id: 'stored-direct-rumor',
      kind: NostrKind.PrivateDirectMessage,
      tags: [],
    })),
    createStoredSignedEvent: vi.fn(() => ({
      id: 'stored-signed-event',
      kind: 1014,
      tags: [],
    })),
    ensureGroupIdentitySecretEpochState: vi.fn().mockResolvedValue({
      secret: {
        version: 2,
        group_pubkey: ndkMocks.groupPubkey,
        group_privkey: 'group-private-key',
        epoch_number: 2,
        epoch_privkey: 'epoch-private-key',
        recovery_state: { members: ['b'.repeat(64)] },
      },
    }),
    ensureRelayConnections: vi.fn().mockResolvedValue(undefined),
    getLoggedInPublicKeyHex: vi.fn(() => 'f'.repeat(64)),
    getOrCreateSigner: vi.fn().mockResolvedValue({
      pubkey: 's'.repeat(64),
    }),
    giftWrapSignedEvent: vi.fn().mockResolvedValue({
      kind: NostrKind.GiftWrap,
      toNostrEvent: async () => ({
        kind: NostrKind.GiftWrap,
        id: 'saved-ticket-wrap',
        sig: 'signature',
      }),
    }),
    ndk: {} as never,
    normalizeEventId: vi.fn((value: unknown) =>
      typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null,
    ),
    normalizeRelayStatusUrl: vi.fn((value: string) =>
      typeof value === 'string' && value.trim() ? value.trim() : null,
    ),
    logMessageRelayDiagnostics: vi.fn(),
    pendingDirectMessageRelayRetryPromises: new Map<string, Promise<void>>(),
    publishEventWithRelayStatuses: vi.fn().mockResolvedValue({
      relayStatuses: [makeRelayStatus()],
      error: null,
    }),
    readDirectMessageRecipientPubkey: vi.fn(() => 'r'.repeat(64)),
    readEpochNumberTag: vi.fn(() => 2),
    readFirstTagValue: vi.fn(() => 'm'.repeat(64)),
    savePrivateKeyHex: vi.fn(() => true),
    sendGiftWrappedRumor: vi
      .fn()
      .mockImplementation(async (recipientPublicKey, relays, rumorKind, rumorFactory, options) => {
        return {
          giftWrapEvent: {
            id: 'gift-wrap-event',
            recipientPublicKey,
            relays,
            rumorKind,
            options,
          },
          rumorEvent: rumorFactory('s'.repeat(64), recipientPublicKey, 123456),
          rumorEventId: 'gift-wrap-event',
          relayStatuses: [makeRelayStatus()],
        };
      }),
    toIsoTimestampFromUnix: vi.fn((value: number | undefined) =>
      typeof value === 'number' ? new Date(value * 1000).toISOString() : '',
    ),
  };

  return deps as Parameters<typeof createUserActions>[0] & typeof deps;
}

describe('userActions runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.chatDataService.init.mockResolvedValue(undefined);
    serviceMocks.chatDataService.getMessageById.mockResolvedValue(null);
    serviceMocks.chatDataService.getChatByPublicKey.mockResolvedValue({
      meta: {
        group_conflicting_epoch: -1,
        group_member_ticket_deliveries: [
          { member_public_key: 'b'.repeat(64), epoch_number: 2, event_id: 'epoch-ticket' },
        ],
      },
    });
    serviceMocks.contactsService.init.mockResolvedValue(undefined);
    serviceMocks.contactsService.getContactByPublicKey.mockResolvedValue(null);
    serviceMocks.nostrEventDataService.init.mockResolvedValue(undefined);
    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue(null);
    serviceMocks.nostrEventDataService.upsertEvent.mockImplementation(async (record) => record);
    ndkMocks.fromNip05.mockReset();
    ndkMocks.giftWrap.mockReset();
  });

  it('resolves nip05 identifiers into normalized pubkeys and relay hints', async () => {
    ndkMocks.fromNip05.mockResolvedValue({
      pubkey: 'A'.repeat(64),
      profile: {
        name: 'Alice',
      },
      relayUrls: [' wss://relay.example ', ''],
    });

    const actions = createUserActions(createDeps());

    await expect(actions.resolveIdentifier('alice@example.com')).resolves.toEqual({
      isValid: true,
      normalizedPubkey: 'a'.repeat(64),
      resolvedName: 'Alice',
      relays: ['wss://relay.example'],
      identifierType: 'nip05',
      error: null,
    });
  });

  it('gives up on a NIP-05 host that never answers', async () => {
    vi.useFakeTimers();
    try {
      ndkMocks.fromNip05.mockReturnValue(new Promise(() => {}));
      const result = createUserActions(createDeps()).resolveIdentifier('alice@unreachable.example');
      await vi.advanceTimersByTimeAsync(NIP05_LOOKUP_TIMEOUT_MS);
      await expect(result).resolves.toMatchObject({
        isValid: false,
        normalizedPubkey: null,
        identifierType: 'nip05',
        error: 'nip05_unresolved',
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('builds direct-message rumor events with trimmed message text and normalized reply ids', async () => {
    const deps = createDeps();
    const actions = createUserActions(deps);

    const giftWrapEvent = await actions.sendDirectMessage(
      'r'.repeat(64),
      '  hello there  ',
      ['wss://relay.example'],
      {
        createdAt: '2026-01-02T00:00:00.000Z',
        replyToEventId: '  REPLY-ID  ',
        publishSelfCopy: true,
      },
    );

    expect(deps.createDirectMessageRumorEvent).toHaveBeenCalledWith(
      's'.repeat(64),
      'r'.repeat(64),
      'hello there',
      123456,
      'reply-id',
      undefined,
    );
    expect(deps.sendGiftWrappedRumor).toHaveBeenCalledWith(
      'r'.repeat(64),
      ['wss://relay.example'],
      NostrKind.PrivateDirectMessage,
      expect.any(Function),
      {
        createdAt: '2026-01-02T00:00:00.000Z',
        replyToEventId: '  REPLY-ID  ',
        publishSelfCopy: true,
      },
    );
    expect(giftWrapEvent).toMatchObject({
      id: 'gift-wrap-event',
    });
  });

  it('stores reaction rumor events with relay statuses after successful publish', async () => {
    const deps = createDeps();
    const actions = createUserActions(deps);

    const rumorEvent = await actions.sendDirectMessageReaction(
      'r'.repeat(64),
      '🔥',
      ' TARGET-ID ',
      'B'.repeat(64),
      ['wss://relay.example'],
    );

    expect(deps.createReactionRumorEvent).toHaveBeenCalledWith(
      's'.repeat(64),
      'r'.repeat(64),
      '🔥',
      'target-id',
      'b'.repeat(64),
      NostrKind.PrivateDirectMessage,
      123456,
    );
    expect(serviceMocks.nostrEventDataService.upsertEvent).toHaveBeenCalledWith({
      event: rumorEvent,
      direction: 'out',
      relay_statuses: [makeRelayStatus()],
    });
  });

  it('does not let manual retry overwrite or bypass a persisted relay pause', async () => {
    const deps = createDeps();
    serviceMocks.chatDataService.getMessageById.mockResolvedValue({ id: 7, event_id: 'event-1' });
    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue({
      direction: 'out',
      event: { id: 'event-1' },
      relay_statuses: [
        {
          ...makeRelayStatus({
            relay_url: 'wss://relay.example',
            status: 'failed',
            detail: 'rate-limited: wait',
          }),
          retry_after: new Date(Date.now() + 120000).toISOString(),
        },
      ],
    });
    await expect(
      createUserActions(deps).retryDirectMessageRelay(7, 'wss://relay.example', 'recipient'),
    ).rejects.toThrow('rate-limited');
    expect(deps.ensureRelayConnections).not.toHaveBeenCalled();
    expect(deps.appendRelayStatusesToMessageEvent).not.toHaveBeenCalled();
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
  });

  it('rejects unauthorized retries before reusing or publishing a cached envelope', async () => {
    const deps = createDeps();
    deps.prepareOutgoingPrivateMessage.mockRejectedValue(new Error('Invalid membership proof'));
    serviceMocks.chatDataService.getMessageById.mockResolvedValue({
      id: 7,
      event_id: 'event-1',
    });
    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue({
      direction: 'out',
      event: {
        id: 'event-1',
        kind: 14,
        created_at: 1700000000,
        pubkey: 's'.repeat(64),
        tags: [['p', 'r'.repeat(64)]],
      },
    });
    await expect(
      createUserActions(deps).retryDirectMessageRelay(7, 'wss://relay.example', 'recipient'),
    ).rejects.toThrow('membership proof');
    expect(ndkMocks.giftWrap).not.toHaveBeenCalled();
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
  });

  it.each(['manual', 'outbox:relay-connected'])(
    'preserves delivery errors and only bypasses cooldown for a manual retry (%s)',
    async (trigger) => {
      const deps = createDeps();
      const actions = createUserActions(deps);
      const failureStatuses = [
        makeRelayStatus({
          relay_url: 'wss://relay.example',
          status: 'failed',
          detail: 'relay down',
        }),
      ];

      serviceMocks.chatDataService.getMessageById.mockResolvedValue({
        id: 7,
        event_id: 'event-1',
      });
      serviceMocks.nostrEventDataService.getEventById.mockResolvedValue({
        direction: 'out',
        event: {
          id: 'event-1',
          kind: NostrKind.PrivateDirectMessage,
          created_at: 1700000000,
          pubkey: 's'.repeat(64),
          tags: [['p', 'r'.repeat(64)]],
        },
      });
      ndkMocks.giftWrap.mockResolvedValue({
        kind: NostrKind.GiftWrap,
        toNostrEvent: async () => ({
          kind: NostrKind.GiftWrap,
          id: 'a'.repeat(64),
          sig: 'b'.repeat(128),
          tags: [],
          content: '',
          pubkey: 'c'.repeat(64),
          created_at: 1700000000,
        }),
      });
      serviceMocks.nostrEventDataService.upsertEvent.mockImplementation(async (input) => input);
      deps.publishEventWithRelayStatuses.mockResolvedValue({
        relayStatuses: failureStatuses,
        error: new Error('publish failed'),
      });

      await expect(
        actions.retryDirectMessageRelay(
          7,
          ' wss://relay.example ',
          'recipient',
          trigger === 'manual' ? undefined : { trigger },
        ),
      ).rejects.toThrow('relay down');
      expect(deps.ensureRelayConnections).toHaveBeenCalledWith(['wss://relay.example'], {
        force: trigger === 'manual',
      });

      expect(deps.appendRelayStatusesToMessageEvent).toHaveBeenNthCalledWith(
        1,
        7,
        [
          makeRelayStatus({
            relay_url: 'wss://relay.example',
            scope: 'recipient',
            status: 'pending',
          }),
        ],
        expect.objectContaining({
          direction: 'out',
          eventId: 'event-1',
        }),
      );
      expect(deps.appendRelayStatusesToMessageEvent).toHaveBeenNthCalledWith(
        2,
        7,
        [
          makeRelayStatus({
            relay_url: 'wss://relay.example',
            scope: 'recipient',
            status: 'failed',
            detail: 'relay down',
          }),
        ],
        expect.objectContaining({
          direction: 'out',
          eventId: 'event-1',
        }),
      );
      expect(deps.logMessageRelayDiagnostics).toHaveBeenCalledWith(
        'retry-start',
        expect.objectContaining({
          messageId: 7,
          eventId: 'event-1',
          relayUrl: 'wss://relay.example',
          scope: 'recipient',
          trigger,
        }),
      );
      expect(deps.logMessageRelayDiagnostics).toHaveBeenCalledWith(
        'retry-failed',
        expect.objectContaining({
          messageId: 7,
          eventId: 'event-1',
          relayUrl: 'wss://relay.example',
          scope: 'recipient',
          trigger,
          error: 'relay down',
        }),
        'warn',
      );
    },
  );

  it('rejects group ticket relay retries when the logged-in user is not the group owner', async () => {
    const deps = createDeps();
    const actions = createUserActions(deps);
    deps.readFirstTagValue.mockReturnValue('b'.repeat(64));

    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue({
      direction: 'out',
      relay_statuses: [
        makeRelayStatus({ relay_url: 'wss://group.example', status: 'failed', detail: 'offline' }),
      ],
      event: {
        id: 'epoch-ticket',
        content: 'epoch-private-key',
        kind: 1014,
        created_at: 1700000000,
        pubkey: ndkMocks.groupPubkey,
        tags: [['p', 'm'.repeat(64)]],
      },
    });
    serviceMocks.contactsService.getContactByPublicKey.mockResolvedValue({
      id: 12,
      public_key: ndkMocks.groupPubkey,
      type: 'group',
      name: 'Launch Group',
      given_name: null,
      meta: {
        owner_public_key: 'a'.repeat(64),
      },
      relays: [],
      sendMessagesToAppRelays: false,
    });

    await expect(
      actions.retryGroupEpochTicketRelay(' epoch-ticket ', ' wss://group.example '),
    ).rejects.toThrow('Only the owner can retry group epoch ticket delivery.');

    expect(deps.ensureGroupIdentitySecretEpochState).not.toHaveBeenCalled();
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).not.toHaveBeenCalled();
  });

  it('marks group ticket relay retries as pending first and failed when republish errors', async () => {
    const deps = createDeps();
    const actions = createUserActions(deps);
    deps.readFirstTagValue.mockReturnValue('b'.repeat(64));
    const failureStatuses = [
      makeRelayStatus({
        relay_url: 'wss://group.example',
        status: 'failed',
        detail: 'member relay down',
      }),
    ];

    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue({
      direction: 'out',
      relay_statuses: [
        makeRelayStatus({ relay_url: 'wss://group.example', status: 'failed', detail: 'offline' }),
      ],
      event: {
        id: 'epoch-ticket',
        content: 'epoch-private-key',
        kind: 1014,
        created_at: 1700000000,
        pubkey: ndkMocks.groupPubkey,
        tags: [['p', 'm'.repeat(64)]],
      },
    });
    serviceMocks.contactsService.getContactByPublicKey.mockResolvedValue({
      id: 12,
      public_key: ndkMocks.groupPubkey,
      type: 'group',
      name: 'Launch Group',
      given_name: null,
      meta: {
        owner_public_key: 'f'.repeat(64),
      },
      relays: [],
      sendMessagesToAppRelays: false,
    });
    deps.publishEventWithRelayStatuses.mockResolvedValue({
      relayStatuses: failureStatuses,
      error: new Error('publish failed'),
    });

    await expect(
      actions.retryGroupEpochTicketRelay(' epoch-ticket ', ' wss://group.example '),
    ).rejects.toThrow('member relay down');

    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).toHaveBeenNthCalledWith(
      1,
      ndkMocks.groupPubkey,
      'b'.repeat(64),
      2,
      [
        makeRelayStatus({
          relay_url: 'wss://group.example',
          scope: 'recipient',
          status: 'pending',
        }),
      ],
      expect.objectContaining({
        direction: 'out',
        eventId: 'epoch-ticket',
        createdAt: '2023-11-14T22:13:20.000Z',
      }),
    );
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).toHaveBeenNthCalledWith(
      2,
      ndkMocks.groupPubkey,
      'b'.repeat(64),
      2,
      [
        makeRelayStatus({
          relay_url: 'wss://group.example',
          scope: 'recipient',
          status: 'failed',
          detail: 'member relay down',
        }),
      ],
      expect.objectContaining({
        direction: 'out',
        eventId: 'epoch-ticket',
        createdAt: '2023-11-14T22:13:20.000Z',
      }),
    );
    expect(deps.giftWrapSignedEvent).toHaveBeenCalled();
  });
  function ticketRetryFixture() {
    const deps = createDeps();
    deps.readFirstTagValue.mockReturnValue('b'.repeat(64));
    const record = {
      direction: 'out',
      event: {
        id: 'epoch-ticket',
        content: 'epoch-private-key',
        kind: 1014,
        created_at: 1700000000,
        pubkey: ndkMocks.groupPubkey,
        tags: [
          ['p', 'b'.repeat(64)],
          ['epoch', '2'],
        ],
      },
      relay_statuses: [
        makeRelayStatus({ relay_url: 'wss://group.example', status: 'failed', detail: 'offline' }),
      ],
      gift_wraps: { recipient: { kind: 1059, id: 'saved-wrap', sig: 'signed-wrap' } },
    };
    serviceMocks.nostrEventDataService.getEventById.mockResolvedValue(record);
    serviceMocks.contactsService.getContactByPublicKey.mockResolvedValue({
      type: 'group',
      public_key: ndkMocks.groupPubkey,
      meta: { owner_public_key: 'f'.repeat(64) },
    });
    return { deps, record, actions: createUserActions(deps) };
  }

  it.each([
    'blocked: no thanks',
    'restricted: membership required',
    'invalid: rejected',
    'relay-rejected: no thanks',
    'banned: refused',
  ])('never retries an explicit ticket refusal: %s', async (detail) => {
    const { deps, record, actions } = ticketRetryFixture();
    record.relay_statuses[0].detail = detail;
    for (const trigger of ['manual', 'outbox:periodic-sweep'])
      await expect(
        actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example', { trigger }),
      ).rejects.toThrow(detail);
    expect(deps.ensureRelayConnections).not.toHaveBeenCalled();
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).not.toHaveBeenCalled();
  });

  it('retains a relay retry deadline and does not clear it with a pending/failed overwrite', async () => {
    const { deps, record, actions } = ticketRetryFixture();
    const refusal = makeRelayStatus({
      relay_url: 'wss://group.example',
      status: 'failed',
      detail: 'rate-limited: wait',
      retry_after: new Date(Date.now() + 120000).toISOString(),
    });
    deps.publishEventWithRelayStatuses.mockResolvedValue({
      relayStatuses: [refusal],
      error: new Error('publish failed'),
    });
    await expect(
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example', {
        trigger: 'outbox:startup',
      }),
    ).rejects.toThrow('rate-limited');
    expect(deps.ensureRelayConnections).toHaveBeenCalledWith(['wss://group.example'], {
      force: false,
    });
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).toHaveBeenCalledTimes(2);
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent.mock.calls[1][3]).toEqual([refusal]);
    record.relay_statuses = [refusal];
    deps.appendRelayStatusesToGroupMemberTicketEvent.mockClear();
    await expect(
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example'),
    ).rejects.toThrow('rate-limited');
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).not.toHaveBeenCalled();
    expect(deps.publishEventWithRelayStatuses).toHaveBeenCalledTimes(1);
  });

  it('joins overlapping retries and republishes the same saved envelope after a missing acknowledgement', async () => {
    const { deps, actions } = ticketRetryFixture();
    await Promise.all([
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example'),
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example', {
        trigger: 'outbox:startup',
      }),
    ]);
    expect(deps.publishEventWithRelayStatuses).toHaveBeenCalledTimes(1);
    await actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example');
    expect(
      deps.publishEventWithRelayStatuses.mock.calls.map(([event]) => (event as any).id),
    ).toEqual(['saved-wrap', 'saved-wrap']);
    expect(deps.giftWrapSignedEvent).not.toHaveBeenCalled();
  });

  it.each([
    'old epoch',
    'removed member',
    'conflicting key',
    'superseded ticket',
    'known conflict',
    'conflicting epoch',
  ])('does not replay a %s', async (scenario) => {
    const { deps, record, actions } = ticketRetryFixture();
    if (scenario === 'old epoch') deps.readEpochNumberTag.mockReturnValue(1);
    if (scenario === 'removed member') deps.readFirstTagValue.mockReturnValue('c'.repeat(64));
    if (scenario === 'conflicting key') record.event.content = 'different-key';
    if (scenario === 'superseded ticket') record.event.id = 'older-ticket';
    if (scenario === 'conflicting epoch')
      serviceMocks.chatDataService.getChatByPublicKey.mockResolvedValue({
        meta: { group_conflicting_epoch: 2 },
      });
    if (scenario === 'known conflict')
      deps.groupRecovery.assertCanSend.mockRejectedValue(new Error('conflict'));
    expect(await actions.canRetryGroupEpochTicket(record.event)).toBe(false);
    await expect(
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example'),
    ).rejects.toThrow();
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
    expect(deps.ensureRelayConnections).not.toHaveBeenCalled();
  });

  it('skips an accepted relay and cancels a retry if the account changes during connection', async () => {
    const { deps, record, actions } = ticketRetryFixture();
    record.relay_statuses[0].status = 'published';
    await actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example');
    expect(deps.ensureRelayConnections).not.toHaveBeenCalled();
    record.relay_statuses[0].status = 'failed';
    deps.ensureRelayConnections.mockImplementation(async () => {
      deps.getLoggedInPublicKeyHex.mockReturnValue('e'.repeat(64));
    });
    await expect(
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example'),
    ).rejects.toThrow('account changed');
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
    expect(deps.appendRelayStatusesToGroupMemberTicketEvent).toHaveBeenCalledTimes(1);
  });

  it('rechecks current membership after waiting for a connection', async () => {
    const { deps, actions } = ticketRetryFixture();
    deps.ensureRelayConnections.mockImplementation(async () => {
      deps.readFirstTagValue.mockReturnValue('c'.repeat(64));
    });
    await expect(
      actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example'),
    ).rejects.toThrow('no longer current');
    expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
  });
  it.each(['published', 'refused'])(
    'rechecks delivery status after waiting for another tab: %s',
    async (outcome) => {
      const { deps, record, actions } = ticketRetryFixture();
      deps.groupRecovery.exclusive.mockImplementation(async (_group, action) => {
        record.relay_statuses[0] = makeRelayStatus({
          relay_url: 'wss://group.example',
          status: outcome === 'published' ? 'published' : 'failed',
          detail: 'blocked: no thanks',
        });
        return action();
      });
      const retry = actions.retryGroupEpochTicketRelay('epoch-ticket', 'wss://group.example');
      if (outcome === 'refused') await expect(retry).rejects.toThrow('blocked:');
      else await retry;
      expect(deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
      expect(deps.appendRelayStatusesToGroupMemberTicketEvent).not.toHaveBeenCalled();
    },
  );
});
