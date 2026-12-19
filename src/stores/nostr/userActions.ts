import type { createGroupRecoveryRuntime } from '#src/stores/nostr/groupRecoveryRuntime.ts';
import type { GroupIdentitySecretContent } from '#src/stores/nostr/types.ts';
import {
  relayStatusRetryAt,
  relayStatusAllowsRetry,
} from '#src/stores/nostr/relayTrafficPolicy.ts';
import NostrClient, {
  giftWrap,
  isValidNip05,
  isValidPubkey,
  ClientEvent,
  NostrKind,
  NostrPrivateKeySigner,
  type NostrSigner,
  NostrUser,
  type NostrEvent,
} from '#src/lib/nostr/client.ts';
import { chatDataService } from '#src/services/chatDataService.ts';
import { contactsService } from '#src/services/contactsService.ts';
import {
  inputSanitizerService,
  type NpubValidationResult,
  type NsecValidationResult,
  type PrivateKeyValidationResult,
} from '#src/services/inputSanitizerService.ts';
import { nostrEventDataService } from '#src/services/nostrEventDataService.ts';
import { getOrCreateOutboundGiftWrap } from '#src/stores/nostr/outboundGiftWrap.ts';
import type {
  GiftWrappedRumorPublishResult,
  NostrIdentifierResolutionResult,
  NostrNip05DataResult,
  SendDirectMessageDeletionOptions,
  SendDirectMessageOptions,
  SendDirectMessageReactionOptions,
} from '#src/stores/nostr/types.ts';
import type { ChatMetadata, MessageRelayStatus } from '#src/types/chat.ts';

// A NIP-05 host that never answers would otherwise hold the lookup for the browser's own
// network timeout, which can be minutes.
export const NIP05_LOOKUP_TIMEOUT_MS = 10_000;

interface UserActionsDeps {
  groupRecovery: Pick<ReturnType<typeof createGroupRecoveryRuntime>, 'exclusive' | 'assertCanSend'>;
  prepareOutgoingPrivateMessage: (
    rumor: ClientEvent,
    recipient: string,
    retry?: boolean,
  ) => Promise<void>;
  appendRelayStatusesToGroupMemberTicketEvent: (
    groupPublicKey: string,
    memberPublicKey: string,
    epochNumber: number,
    relayStatuses: MessageRelayStatus[],
    options?: {
      event?: NostrEvent;
      direction?: 'in' | 'out';
      eventId?: string;
      createdAt?: string;
    },
  ) => Promise<void>;
  appendRelayStatusesToMessageEvent: (
    messageId: number,
    relayStatuses: MessageRelayStatus[],
    options?: {
      event?: NostrEvent;
      direction?: 'in' | 'out';
      eventId?: string;
    },
  ) => Promise<void>;
  buildFailedOutboundRelayStatuses: (
    relayUrls: string[],
    scope: 'recipient' | 'self',
    detail: string,
  ) => MessageRelayStatus[];
  buildPendingOutboundRelayStatuses: (
    relayUrls: string[],
    scope: 'recipient' | 'self',
  ) => MessageRelayStatus[];
  createDirectMessageRumorEvent: (
    senderPubkey: string,
    recipientPubkey: string,
    message: string,
    createdAt?: number,
    replyToEventId?: string | null,
    additionalTags?: string[][],
  ) => ClientEvent;
  createEventDeletionRumorEvent: (
    senderPubkey: string,
    recipientPubkey: string,
    targetEventId: string,
    targetKind: number,
    createdAt?: number,
  ) => ClientEvent;
  createReactionRumorEvent: (
    senderPubkey: string,
    recipientPubkey: string,
    emoji: string,
    targetEventId: string,
    targetAuthorPublicKey: string,
    targetKind: number,
    createdAt?: number,
  ) => ClientEvent;
  createStoredDirectMessageRumorEvent: (event: NostrEvent) => ClientEvent | null;
  createStoredSignedEvent: (event: NostrEvent) => ClientEvent | null;
  ensureGroupIdentitySecretEpochState: (
    groupContact: Awaited<ReturnType<typeof contactsService.getContactByPublicKey>>,
    seedRelayUrls?: string[],
  ) => Promise<{ secret: GroupIdentitySecretContent }>;
  ensureRelayConnections: (relayUrls: string[], options?: { force?: boolean }) => Promise<void>;
  getLoggedInPublicKeyHex: () => string | null;
  getOrCreateSigner: () => Promise<NostrSigner & { pubkey: string }>;
  giftWrapSignedEvent: (
    signedEvent: ClientEvent,
    recipient: NostrUser,
    signer: NostrSigner,
  ) => Promise<ClientEvent>;
  ndk: NostrClient;
  normalizeEventId: (value: unknown) => string | null;
  normalizeRelayStatusUrl: (value: string) => string | null;
  logMessageRelayDiagnostics: (
    phase: string,
    details: Record<string, unknown>,
    level?: 'info' | 'warn' | 'error',
  ) => void;
  pendingDirectMessageRelayRetryPromises: Map<string, Promise<void>>;
  publishEventWithRelayStatuses: (
    event: { kind: number },
    relayUrls: string[],
    scope?: 'recipient' | 'self',
  ) => Promise<{ relayStatuses: MessageRelayStatus[]; error: Error | null }>;
  readDirectMessageRecipientPubkey: (event: NostrEvent) => string | null;
  readEpochNumberTag: (tags: string[][]) => number | null;
  readFirstTagValue: (tags: string[][], tagName: string) => string | null;
  savePrivateKeyHex: (hexPrivateKey: string) => Promise<boolean>;
  sendGiftWrappedRumor: (
    recipientPublicKey: string,
    relays: string[],
    rumorKind: number,
    rumorFactory: (
      senderPubkey: string,
      normalizedRecipientPubkey: string,
      createdAt?: number,
    ) => ClientEvent,
    options?: {
      localMessageId?: number;
      createdAt?: string;
      publishSelfCopy?: boolean;
    },
  ) => Promise<GiftWrappedRumorPublishResult>;
  toIsoTimestampFromUnix: (value: number | undefined) => string;
}

interface RetryDirectMessageRelayOptions {
  trigger?: string;
}

export function createUserActions({
  groupRecovery,
  appendRelayStatusesToGroupMemberTicketEvent,
  prepareOutgoingPrivateMessage,
  appendRelayStatusesToMessageEvent,
  buildFailedOutboundRelayStatuses,
  buildPendingOutboundRelayStatuses,
  createDirectMessageRumorEvent,
  createEventDeletionRumorEvent,
  createReactionRumorEvent,
  createStoredDirectMessageRumorEvent,
  createStoredSignedEvent,
  ensureGroupIdentitySecretEpochState,
  ensureRelayConnections,
  getLoggedInPublicKeyHex,
  getOrCreateSigner,
  giftWrapSignedEvent,
  ndk,
  normalizeEventId,
  normalizeRelayStatusUrl,
  logMessageRelayDiagnostics,
  pendingDirectMessageRelayRetryPromises,
  publishEventWithRelayStatuses,
  readDirectMessageRecipientPubkey,
  readEpochNumberTag,
  readFirstTagValue,
  savePrivateKeyHex,
  sendGiftWrappedRumor,
  toIsoTimestampFromUnix,
}: UserActionsDeps) {
  function validateNsec(input: string): NsecValidationResult {
    return inputSanitizerService.validateNsec(input);
  }

  function validatePrivateKey(input: string): PrivateKeyValidationResult {
    return inputSanitizerService.validatePrivateKey(input);
  }

  async function savePrivateKeyFromNsec(input: string): Promise<NsecValidationResult> {
    const validation = validateNsec(input);
    if (!validation.isValid || !validation.hexPrivateKey) {
      return validation;
    }

    await savePrivateKeyHex(validation.hexPrivateKey);
    return validation;
  }

  async function savePrivateKey(input: string): Promise<PrivateKeyValidationResult> {
    const validation = validatePrivateKey(input);
    if (!validation.isValid || !validation.hexPrivateKey) {
      return validation;
    }

    await savePrivateKeyHex(validation.hexPrivateKey);
    return validation;
  }

  function validateNpub(input: string): NpubValidationResult {
    return inputSanitizerService.validateNpub(input);
  }

  async function getNip05Data(identifier: string): Promise<NostrNip05DataResult> {
    const value = identifier.trim();
    if (!value || !isValidNip05(value)) {
      return {
        isValid: false,
        normalizedPubkey: null,
        name: null,
        relays: [],
        error: 'invalid',
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const user = await Promise.race([
        NostrUser.fromNip05(value, ndk, true),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('NIP-05 lookup timed out')),
            NIP05_LOOKUP_TIMEOUT_MS,
          );
        }),
      ]);
      const normalizedPubkey = user?.pubkey?.toLowerCase() ?? null;

      if (!normalizedPubkey || !isValidPubkey(normalizedPubkey)) {
        return {
          isValid: false,
          normalizedPubkey: null,
          name: null,
          relays: [],
          error: 'nip05_unresolved',
        };
      }

      const relays = inputSanitizerService.normalizeStringArray(user?.relayUrls ?? []);

      return {
        isValid: true,
        normalizedPubkey,
        name: user?.profile?.name?.trim() || inputSanitizerService.extractNip05Name(value),
        relays,
        error: null,
      };
    } catch {
      return {
        isValid: false,
        normalizedPubkey: null,
        name: null,
        relays: [],
        error: 'nip05_unresolved',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveIdentifier(input: string): Promise<NostrIdentifierResolutionResult> {
    const value = input.trim();
    if (!value) {
      return {
        isValid: false,
        normalizedPubkey: null,
        resolvedName: null,
        relays: [],
        identifierType: null,
        error: 'invalid',
      };
    }

    if (value.includes('@')) {
      const nip05Data = await getNip05Data(value);
      return {
        isValid: nip05Data.isValid,
        normalizedPubkey: nip05Data.normalizedPubkey,
        resolvedName: nip05Data.name,
        relays: nip05Data.relays,
        identifierType: 'nip05',
        error: nip05Data.error,
      };
    }

    if (isValidPubkey(value)) {
      return {
        isValid: true,
        normalizedPubkey: value.toLowerCase(),
        resolvedName: null,
        relays: [],
        identifierType: 'pubkey',
        error: null,
      };
    }

    const npubValidation = validateNpub(value);
    return {
      isValid: npubValidation.isValid,
      normalizedPubkey: npubValidation.normalizedPubkey,
      resolvedName: null,
      relays: [],
      identifierType: 'pubkey',
      error: npubValidation.isValid ? null : 'invalid',
    };
  }

  async function sendDirectMessage(
    recipientPublicKey: string,
    textMessage: string,
    relays: string[],
    options: SendDirectMessageOptions = {},
  ): Promise<NostrEvent> {
    const message = textMessage.trim();
    if (!message) {
      throw new Error('Message cannot be empty.');
    }

    const replyTargetEventId = normalizeEventId(options.replyToEventId);

    const publishResult = await sendGiftWrappedRumor(
      recipientPublicKey,
      relays,
      NostrKind.PrivateDirectMessage,
      (senderPubkey, normalizedRecipientPubkey, createdAt) => {
        return createDirectMessageRumorEvent(
          senderPubkey,
          normalizedRecipientPubkey,
          message,
          createdAt,
          replyTargetEventId,
          options.additionalTags,
        );
      },
      options,
    );
    return publishResult.giftWrapEvent;
  }

  async function sendDirectMessageReaction(
    recipientPublicKey: string,
    emoji: string,
    targetEventId: string,
    targetAuthorPublicKey: string,
    relays: string[],
    options: SendDirectMessageReactionOptions = {},
  ): Promise<NostrEvent | null> {
    const normalizedEmoji = emoji.trim();
    const normalizedTargetEventId = normalizeEventId(targetEventId);
    const normalizedTargetAuthorPublicKey =
      inputSanitizerService.normalizeHexKey(targetAuthorPublicKey);
    if (!normalizedEmoji) {
      throw new Error('Reaction emoji is required.');
    }

    if (!normalizedTargetEventId) {
      throw new Error('Reaction target event id is required.');
    }

    if (!normalizedTargetAuthorPublicKey) {
      throw new Error('Reaction target author public key is required.');
    }

    const targetKind =
      Number.isInteger(options.targetKind) && Number(options.targetKind) > 0
        ? Number(options.targetKind)
        : NostrKind.PrivateDirectMessage;

    const publishResult = await sendGiftWrappedRumor(
      recipientPublicKey,
      relays,
      NostrKind.Reaction,
      (senderPubkey, normalizedRecipientPubkey, createdAt) => {
        return createReactionRumorEvent(
          senderPubkey,
          normalizedRecipientPubkey,
          normalizedEmoji,
          normalizedTargetEventId,
          normalizedTargetAuthorPublicKey,
          targetKind,
          createdAt,
        );
      },
      {
        createdAt: options.createdAt,
        publishSelfCopy: options.publishSelfCopy,
      },
    );
    if (publishResult.rumorEvent) {
      await nostrEventDataService.upsertEvent({
        event: publishResult.rumorEvent,
        direction: 'out',
        relay_statuses: publishResult.relayStatuses,
      });
    }

    return publishResult.rumorEvent;
  }

  async function sendDirectMessageDeletion(
    recipientPublicKey: string,
    targetEventId: string,
    targetKind: number,
    relays: string[],
    options: SendDirectMessageDeletionOptions = {},
  ): Promise<NostrEvent | null> {
    const normalizedTargetEventId = normalizeEventId(targetEventId);
    if (!normalizedTargetEventId) {
      throw new Error('Deletion target event id is required.');
    }

    if (!Number.isInteger(targetKind) || Number(targetKind) <= 0) {
      throw new Error('Deletion target kind is required.');
    }

    const publishResult = await sendGiftWrappedRumor(
      recipientPublicKey,
      relays,
      NostrKind.EventDeletion,
      (senderPubkey, normalizedRecipientPubkey, createdAt) => {
        return createEventDeletionRumorEvent(
          senderPubkey,
          normalizedRecipientPubkey,
          normalizedTargetEventId,
          Number(targetKind),
          createdAt,
        );
      },
      {
        createdAt: options.createdAt,
        publishSelfCopy: options.publishSelfCopy,
      },
    );

    return publishResult.rumorEvent;
  }

  async function retryDirectMessageRelay(
    messageId: number,
    relayUrl: string,
    scope: 'recipient' | 'self',
    options: RetryDirectMessageRelayOptions = {},
  ): Promise<void> {
    const normalizedMessageId = Number(messageId);
    const normalizedRelayUrl = normalizeRelayStatusUrl(relayUrl);
    const trigger = options.trigger?.trim() || 'manual';
    if (
      !Number.isInteger(normalizedMessageId) ||
      normalizedMessageId <= 0 ||
      !normalizedRelayUrl ||
      (scope !== 'recipient' && scope !== 'self')
    ) {
      throw new Error('Invalid relay retry input.');
    }

    const retryKey = `${normalizedMessageId}|${scope}|${normalizedRelayUrl}`;
    const existingRetryPromise = pendingDirectMessageRelayRetryPromises.get(retryKey);
    if (existingRetryPromise) {
      logMessageRelayDiagnostics('retry-join-existing', {
        messageId: normalizedMessageId,
        relayUrl: normalizedRelayUrl,
        scope,
        trigger,
      });
      return existingRetryPromise;
    }

    const retryPromise = (async () => {
      await Promise.all([chatDataService.init(), nostrEventDataService.init()]);

      const message = await chatDataService.getMessageById(normalizedMessageId);
      if (!message?.event_id) {
        throw new Error('Message is missing a persisted event id.');
      }

      const storedEvent = await nostrEventDataService.getEventById(message.event_id);
      if (!storedEvent || storedEvent.direction !== 'out') {
        throw new Error('No outbound nostr event found for this message.');
      }

      const previousStatus = storedEvent.relay_statuses?.find(
        (status) =>
          status.relay_url === normalizedRelayUrl &&
          status.scope === scope &&
          status.direction === 'outbound',
      );
      if (previousStatus && relayStatusRetryAt(previousStatus) > Date.now())
        throw new Error('rate-limited: Relay requested a pause before retrying this message.');

      const rumorEvent = createStoredDirectMessageRumorEvent(storedEvent.event);
      if (!rumorEvent) {
        throw new Error('Failed to rebuild the direct message event for retry.');
      }

      const signer = await getOrCreateSigner();
      const recipientPubkey = readDirectMessageRecipientPubkey(storedEvent.event);
      if (!recipientPubkey) {
        throw new Error('Stored direct message event is missing a recipient.');
      }

      await prepareOutgoingPrivateMessage(rumorEvent, recipientPubkey, true);

      logMessageRelayDiagnostics('retry-start', {
        messageId: normalizedMessageId,
        eventId: message.event_id,
        relayUrl: normalizedRelayUrl,
        scope,
        trigger,
      });

      await appendRelayStatusesToMessageEvent(
        normalizedMessageId,
        buildPendingOutboundRelayStatuses([normalizedRelayUrl], scope),
        {
          event: storedEvent.event,
          direction: 'out',
          eventId: message.event_id,
        },
      );

      try {
        await ensureRelayConnections([normalizedRelayUrl], { force: trigger === 'manual' });
        const recipient =
          scope === 'self'
            ? new NostrUser({ pubkey: signer.pubkey })
            : new NostrUser({ pubkey: recipientPubkey });
        const giftWrapEvent = new ClientEvent(
          ndk,
          await getOrCreateOutboundGiftWrap(storedEvent.event, scope, () =>
            giftWrap(rumorEvent, recipient, signer as any, {
              rumorKind: NostrKind.PrivateDirectMessage,
            }),
          ),
        );
        await prepareOutgoingPrivateMessage(rumorEvent, recipientPubkey, true);
        const publishResult = await publishEventWithRelayStatuses(
          giftWrapEvent as { kind: number },
          [normalizedRelayUrl],
          scope,
        );

        await appendRelayStatusesToMessageEvent(normalizedMessageId, publishResult.relayStatuses, {
          event: storedEvent.event,
          direction: 'out',
          eventId: message.event_id,
        });

        if (publishResult.error) {
          const failedRelayStatus = publishResult.relayStatuses.find(
            (relayStatus) =>
              relayStatus.relay_url === normalizedRelayUrl && relayStatus.status === 'failed',
          );
          const detail = failedRelayStatus?.detail?.trim();
          if (detail) {
            throw new Error(detail);
          }

          throw publishResult.error;
        }

        logMessageRelayDiagnostics('retry-success', {
          messageId: normalizedMessageId,
          eventId: message.event_id,
          relayUrl: normalizedRelayUrl,
          scope,
          trigger,
        });
      } catch (error) {
        const retryFailureDetail =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : 'Failed to publish event.';

        await appendRelayStatusesToMessageEvent(
          normalizedMessageId,
          buildFailedOutboundRelayStatuses([normalizedRelayUrl], scope, retryFailureDetail),
          {
            event: storedEvent.event,
            direction: 'out',
            eventId: message.event_id,
          },
        );

        logMessageRelayDiagnostics(
          'retry-failed',
          {
            messageId: normalizedMessageId,
            eventId: message.event_id,
            relayUrl: normalizedRelayUrl,
            scope,
            trigger,
            error: retryFailureDetail,
          },
          'warn',
        );

        throw error;
      }
    })().finally(() => {
      pendingDirectMessageRelayRetryPromises.delete(retryKey);
    });

    pendingDirectMessageRelayRetryPromises.set(retryKey, retryPromise);
    return retryPromise;
  }

  const pendingGroupTicketRetries = new Map<string, Promise<void>>();

  async function currentGroupTicketSecret(
    event: NostrEvent,
  ): Promise<GroupIdentitySecretContent | null> {
    const account = getLoggedInPublicKeyHex();
    const group = event.pubkey;
    const member = readFirstTagValue(event.tags, 'p');
    const contact = await contactsService.getContactByPublicKey(group);
    if (!account || contact?.type !== 'group' || contact.meta.owner_public_key !== account)
      throw new Error('Only the owner can retry group epoch ticket delivery.');
    if (contact.meta.group_recovery_conflicts?.length) return null;
    const { secret } = await ensureGroupIdentitySecretEpochState(contact, []);
    if (
      event.kind !== 1014 ||
      readEpochNumberTag(event.tags) !== secret.epoch_number ||
      event.content !== secret.epoch_privkey ||
      !member ||
      !secret.recovery_state?.members.includes(member)
    )
      return null;
    const chat = await chatDataService.getChatByPublicKey(group);
    const meta = (chat?.meta ?? {}) as ChatMetadata;
    const latest = meta.group_member_ticket_deliveries?.find(
      (delivery) =>
        delivery.member_public_key === member && delivery.epoch_number === secret.epoch_number,
    );
    if (latest?.event_id !== event.id || Number(meta.group_conflicting_epoch ?? -1) >= 0)
      return null;
    const epochPublicKey = new NostrPrivateKeySigner(secret.epoch_privkey!, ndk).pubkey;
    if (meta.current_epoch_public_key && meta.current_epoch_public_key !== epochPublicKey)
      return null;
    // Local verified state only: retrying an already-issued ticket adds no discovery queries.
    await groupRecovery.assertCanSend(group, epochPublicKey);
    if (getLoggedInPublicKeyHex() !== account) throw new Error('The active account changed.');
    return secret;
  }

  async function canRetryGroupEpochTicket(event: NostrEvent): Promise<boolean> {
    try {
      return Boolean(await currentGroupTicketSecret(event));
    } catch {
      return false;
    }
  }

  async function retryGroupEpochTicketRelay(
    eventId: string,
    relayUrl: string,
    options: RetryDirectMessageRelayOptions = {},
  ): Promise<void> {
    const normalizedEventId = normalizeEventId(eventId);
    const normalizedRelayUrl = normalizeRelayStatusUrl(relayUrl);
    const account = getLoggedInPublicKeyHex();
    if (!normalizedEventId || !normalizedRelayUrl || !account)
      throw new Error('Invalid group ticket relay retry input.');
    const key = `${account}:${normalizedEventId}:${normalizedRelayUrl}`;
    const existing = pendingGroupTicketRetries.get(key);
    if (existing) return existing;
    const check = () => {
      if (getLoggedInPublicKeyHex() !== account) throw new Error('The active account changed.');
    };
    const operation = (async () => {
      await Promise.all([
        contactsService.init(),
        chatDataService.init(),
        nostrEventDataService.init(),
      ]);
      check();
      const storedEvent = await nostrEventDataService.getEventById(normalizedEventId);
      if (!storedEvent || storedEvent.direction !== 'out')
        throw new Error('No outbound group ticket event found for retry.');
      check();
      const previousStatus = storedEvent.relay_statuses?.find(
        (status) =>
          status.relay_url === normalizedRelayUrl &&
          status.scope === 'recipient' &&
          status.direction === 'outbound',
      );
      if (!previousStatus) throw new Error('No recorded ticket delivery to this relay.');
      if (previousStatus.status === 'published') return;
      if (!relayStatusAllowsRetry(previousStatus))
        throw new Error(previousStatus.detail || 'Relay delivery is paused or refused.');
      const signedEpochTicketEvent = createStoredSignedEvent(storedEvent.event);
      if (!signedEpochTicketEvent || signedEpochTicketEvent.kind !== 1014) {
        throw new Error('Failed to rebuild the group epoch ticket for retry.');
      }

      const groupPublicKey = inputSanitizerService.normalizeHexKey(storedEvent.event.pubkey);
      const memberPublicKey = inputSanitizerService.normalizeHexKey(
        readFirstTagValue(storedEvent.event.tags, 'p') ?? '',
      );
      const epochNumber = readEpochNumberTag(storedEvent.event.tags);
      const createdAt = toIsoTimestampFromUnix(storedEvent.event.created_at);
      if (!groupPublicKey || !memberPublicKey || epochNumber === null || !createdAt) {
        throw new Error('Stored group epoch ticket is missing retry metadata.');
      }

      return groupRecovery.exclusive(groupPublicKey, async () => {
        check();
        // Another tab may have delivered or received a refusal while we waited for its lock.
        const latest = await nostrEventDataService.getEventById(normalizedEventId);
        check();
        const status = latest?.relay_statuses.find(
          (entry) =>
            entry.relay_url === normalizedRelayUrl &&
            entry.scope === 'recipient' &&
            entry.direction === 'outbound',
        );
        if (!status) throw new Error('No recorded ticket delivery to this relay.');
        if (status.status === 'published') return;
        if (!relayStatusAllowsRetry(status))
          throw new Error(status.detail || 'Relay delivery is paused or refused.');
        const secret = await currentGroupTicketSecret(storedEvent.event);
        if (!secret)
          throw new Error('This invitation is no longer current. Refresh group members.');
        check();
        const groupSigner = new NostrPrivateKeySigner(secret.group_privkey, ndk);
        if (groupSigner.pubkey !== groupPublicKey)
          throw new Error('Decrypted group private key does not match the group public key.');
        const metadata = {
          event: storedEvent.event,
          direction: 'out' as const,
          eventId: normalizedEventId,
          createdAt,
        };
        await appendRelayStatusesToGroupMemberTicketEvent(
          groupPublicKey,
          memberPublicKey,
          epochNumber,
          buildPendingOutboundRelayStatuses([normalizedRelayUrl], 'recipient'),
          metadata,
        );
        let finalized = false;
        try {
          check();
          await ensureRelayConnections([normalizedRelayUrl], {
            force: !options.trigger || options.trigger === 'manual',
          });
          check();
          const giftWrapEvent = new ClientEvent(
            ndk,
            await getOrCreateOutboundGiftWrap(storedEvent.event, 'recipient', () =>
              giftWrapSignedEvent(
                signedEpochTicketEvent,
                new NostrUser({ pubkey: memberPublicKey }),
                groupSigner,
              ),
            ),
          );
          check();
          // Recheck after async connection/encryption work, before putting keys on the wire.
          if (!(await currentGroupTicketSecret(storedEvent.event)))
            throw new Error('This invitation is no longer current. Refresh group members.');
          check();
          const result = await publishEventWithRelayStatuses(
            giftWrapEvent,
            [normalizedRelayUrl],
            'recipient',
          );
          check();
          await appendRelayStatusesToGroupMemberTicketEvent(
            groupPublicKey,
            memberPublicKey,
            epochNumber,
            result.relayStatuses,
            metadata,
          );
          finalized = true;
          if (result.error)
            throw new Error(
              result.relayStatuses.find((status) => status.status === 'failed')?.detail ||
                result.error.message,
            );
        } catch (error) {
          check();
          // Do not overwrite the relay's persisted retry_after deadline or refusal.
          if (!finalized)
            await appendRelayStatusesToGroupMemberTicketEvent(
              groupPublicKey,
              memberPublicKey,
              epochNumber,
              buildFailedOutboundRelayStatuses(
                [normalizedRelayUrl],
                'recipient',
                error instanceof Error ? error.message : 'Failed to publish epoch ticket.',
              ),
              metadata,
            );
          throw error;
        }
      });
    })().finally(() => pendingGroupTicketRetries.delete(key));
    pendingGroupTicketRetries.set(key, operation);
    return operation;
  }

  return {
    getNip05Data,
    resolveIdentifier,
    retryDirectMessageRelay,
    retryGroupEpochTicketRelay,
    canRetryGroupEpochTicket,
    savePrivateKey,
    savePrivateKeyFromNsec,
    sendDirectMessage,
    sendDirectMessageDeletion,
    sendDirectMessageReaction,
    validateNpub,
    validateNsec,
    validatePrivateKey,
  };
}
