import { afterEach, describe, expect, it, vi } from 'vitest';
import NostrClient, { NostrPrivateKeySigner } from '#src/lib/nostr/client.ts';
import { nostrEventDataService } from '#src/services/nostrEventDataService.ts';
import { contactsService } from '#src/services/contactsService.ts';
import type { RelaySaveStatus } from '#src/stores/nostr/types.ts';
import { createGroupEpochPublishRuntime } from '#src/stores/nostr/groupEpochPublishRuntime.ts';

afterEach(() => vi.restoreAllMocks());
function setup() {
  const saved = new Map();
  vi.spyOn(nostrEventDataService, 'getEventById').mockImplementation(
    async (id) => saved.get(id) ?? null,
  );
  vi.spyOn(nostrEventDataService, 'upsertEvent').mockImplementation(async (entry) => {
    saved.set(entry.event.id, entry);
    return entry as any;
  });
  const group = NostrPrivateKeySigner.generate(),
    owner = NostrPrivateKeySigner.generate(),
    member = NostrPrivateKeySigner.generate();
  const secret = {
    version: 2,
    group_pubkey: group.pubkey,
    group_privkey: group.privateKey,
    epoch_number: 1,
    epoch_privkey: NostrPrivateKeySigner.generate().privateKey,
    recovery_state: {
      members: [owner.pubkey, member.pubkey],
      owners: [owner.pubkey],
      relays: ['wss://relay.example/'],
    },
  };
  const contact = {
    id: 1,
    public_key: group.pubkey,
    type: 'group' as const,
    name: 'Group',
    given_name: null,
    meta: { owner_public_key: owner.pubkey, group_private_key_encrypted: 'encrypted' },
    relays: [{ url: 'wss://relay.example/', read: true, write: true }],
    sendMessagesToAppRelays: false,
  };
  vi.spyOn(contactsService, 'init').mockResolvedValue();
  vi.spyOn(contactsService, 'getContactByPublicKey').mockResolvedValue(contact);
  const recovery = {
    exclusive: async (_key: string, action: () => Promise<unknown>) => action(),
    secretFor: vi.fn(async () => secret),
    current: vi.fn(async () => secret),
    update: vi.fn(async (_group: string, members: string[]) => {
      secret.recovery_state.members = members;
      return secret;
    }),
    assertCurrent: vi.fn(async () => {}),
  };
  const deps = {
    ndk: new NostrClient(),
    recovery,
    persistIncomingGroupEpochTicket: vi.fn(async () => {}),
    getLoggedInPublicKeyHex: () => owner.pubkey,
    ensureGroupIdentitySecretEpochState: async () => ({ contact, secret }),
    giftWrapSignedEvent: vi.fn(async (event: any) => event),
    ensureRelayConnections: vi.fn(async () => {}),
    publishEventWithRelayStatuses: vi.fn(async () => ({ relayStatuses: [], error: null })),
    buildRelaySaveStatus: vi.fn((): RelaySaveStatus => ({
      relayUrls: [],
      publishedRelayUrls: [],
      failedRelayUrls: [],
      errorMessage: null,
    })),
    appendRelayStatusesToGroupMemberTicketEvent: vi.fn(async () => {}),
    buildPendingOutboundRelayStatuses: () => [],
    buildFailedOutboundRelayStatuses: () => [],
    normalizeEventId: (id: string) => id,
    toStoredNostrEvent: async (e: any) => e.rawEvent(),
    toIsoTimestampFromUnix: (n: number) => new Date(n * 1000).toISOString(),
    publishGroupMetadata: vi.fn(async () => {}),
    publishGroupRelayList: vi.fn(async (): Promise<RelaySaveStatus> => ({
      relayUrls: ['wss://relay.example/'],
      publishedRelayUrls: ['wss://relay.example/'],
      failedRelayUrls: [],
      errorMessage: null,
    })),
    publishGroupMembershipFollowSet: vi.fn(),
    publishGroupMembershipRosterFollowSet: vi.fn(),
  };
  return {
    group,
    owner,
    member,
    secret,
    contact,
    recovery,
    deps,
    runtime: createGroupEpochPublishRuntime(deps as any),
  };
}
describe('recoverable group membership publication', () => {
  it.each(['add', 'remove'] as const)(
    'republishes the committed relay list once before tickets when members %s',
    async (change) => {
      const f = setup();
      f.contact.relays[0].read = false;
      const keys =
        change === 'add' ? [f.member.pubkey, NostrPrivateKeySigner.generate().pubkey] : [];
      await f.runtime.publishGroupMemberChanges(f.group.pubkey, keys);
      expect(f.deps.publishGroupRelayList).toHaveBeenCalledExactlyOnceWith(
        f.group.pubkey,
        f.contact.relays,
        f.secret.recovery_state.relays,
      );
      expect(f.deps.publishGroupMetadata).toHaveBeenCalledExactlyOnceWith(
        f.group.pubkey,
        { name: 'Group', group: true },
        f.secret.recovery_state.relays,
      );
      expect(f.deps.publishGroupMetadata.mock.invocationCallOrder[0]).toBeLessThan(
        f.deps.giftWrapSignedEvent.mock.invocationCallOrder[0],
      );
      expect(f.recovery.update.mock.invocationCallOrder[0]).toBeLessThan(
        f.deps.publishGroupRelayList.mock.invocationCallOrder[0],
      );
      expect(f.deps.publishGroupRelayList.mock.invocationCallOrder[0]).toBeLessThan(
        f.deps.giftWrapSignedEvent.mock.invocationCallOrder[0],
      );
    },
  );
  it.each(['refused', 'unavailable'] as const)(
    'still delivers epoch tickets and reports a %s relay-list publication',
    async (failure) => {
      const f = setup();
      if (failure === 'unavailable')
        f.deps.publishGroupRelayList.mockRejectedValue(new Error('Relay unavailable'));
      else
        f.deps.publishGroupRelayList.mockResolvedValue({
          relayUrls: ['wss://relay.example/'],
          publishedRelayUrls: [],
          failedRelayUrls: ['wss://relay.example/'],
          errorMessage: 'blocked: no',
        });
      await expect(
        f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]),
      ).rejects.toThrow('group relay list needs a retry');
      expect(f.deps.giftWrapSignedEvent).toHaveBeenCalledTimes(2);
      expect(f.deps.publishGroupRelayList).toHaveBeenCalledTimes(1);
      expect(f.deps.publishGroupMembershipRosterFollowSet).toHaveBeenCalledTimes(1);
    },
  );
  it('accepts discovery publication through one healthy relay when a replica is unavailable', async () => {
    const f = setup();
    f.deps.publishGroupRelayList.mockResolvedValue({
      relayUrls: ['wss://relay.example/', 'wss://offline.example/'],
      publishedRelayUrls: ['wss://relay.example/'],
      failedRelayUrls: ['wss://offline.example/'],
      errorMessage: 'Relay unavailable',
    });
    await expect(
      f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]),
    ).resolves.toMatchObject({ attemptedMemberCount: 2 });
    expect(f.deps.publishGroupMetadata).toHaveBeenCalledTimes(1);
    expect(f.deps.giftWrapSignedEvent).toHaveBeenCalledTimes(2);
  });
  it('publishes only public profile fields, excluding private contact state', async () => {
    const f = setup();
    const publicFields = {
      name: 'Public name',
      about: 'About',
      picture: 'https://example.com/picture',
      display_name: 'Display',
      website: 'https://example.com',
      banner: 'https://example.com/banner',
      nip05: 'group@example.com',
      lud06: 'lnurl',
      lud16: 'group@example.com',
      bot: true,
      birthday: { year: 2020, month: 1, day: 1 },
    };
    Object.assign(f.contact.meta, publicFields, {
      group_members: [f.owner.pubkey, f.member.pubkey],
      group_recovery_conflicts: ['private recovery'],
      muted: true,
      pinned: 'a'.repeat(64),
      pinned_created_at: 123,
    });
    await f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]);
    expect(f.deps.publishGroupMetadata).toHaveBeenCalledExactlyOnceWith(
      f.group.pubkey,
      { ...publicFields, group: true },
      f.secret.recovery_state.relays,
    );
  });
  it('still delivers tickets and the relay list when profile publication fails', async () => {
    const f = setup();
    f.deps.publishGroupMetadata.mockRejectedValue(new Error('blocked: no'));
    await expect(
      f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]),
    ).rejects.toThrow('group profile needs a retry');
    expect(f.deps.giftWrapSignedEvent).toHaveBeenCalledTimes(2);
    expect(f.deps.publishGroupRelayList).toHaveBeenCalledTimes(1);
    expect(f.deps.publishGroupMetadata).toHaveBeenCalledTimes(1);
    expect(f.deps.publishGroupMembershipRosterFollowSet).toHaveBeenCalledTimes(1);
  });
  it('resends an existing member ticket without rotating the epoch or rewriting membership', async () => {
    const f = setup();
    const before = JSON.stringify(f.secret);
    await f.runtime.sendGroupEpochTicket(f.group.pubkey, f.member.pubkey);
    const ticket = f.deps.giftWrapSignedEvent.mock.calls[0][0];
    expect(ticket.verifySignature()).toBe(true);
    expect(ticket.tags).toEqual([
      ['p', f.member.pubkey],
      ['epoch', String(f.secret.epoch_number)],
    ]);
    expect(ticket.content).toBe(f.secret.epoch_privkey);
    expect(JSON.stringify(f.secret)).toBe(before);
    expect(f.recovery.update).not.toHaveBeenCalled();
    expect(f.deps.publishGroupMembershipFollowSet).not.toHaveBeenCalled();
    expect(f.deps.publishGroupRelayList).not.toHaveBeenCalled();
    expect(f.deps.publishGroupMetadata).not.toHaveBeenCalled();
  });
  it('does not distribute keys or overwrite membership when recovery state cannot be committed', async () => {
    const f = setup();
    f.recovery.update.mockRejectedValue(new Error('Recovery relay unavailable'));
    await expect(
      f.runtime.rotateGroupEpochAndSendTickets(f.group.pubkey, [f.member.pubkey]),
    ).rejects.toThrow('Recovery relay unavailable');
    expect(f.deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
    expect(f.deps.publishGroupMembershipFollowSet).not.toHaveBeenCalled();
  });
  it('rejects a stale membership form even if background state has advanced', async () => {
    const f = setup();
    await expect(
      f.runtime.publishGroupMemberChanges(
        f.group.pubkey,
        [f.member.pubkey],
        [],
        'old-reviewed-revision',
      ),
    ).rejects.toThrow('since you opened this form');
    expect(f.recovery.update).not.toHaveBeenCalled();
    expect(f.deps.giftWrapSignedEvent).not.toHaveBeenCalled();
  });
  it('requires current state even for resending an existing invitation', async () => {
    const f = setup();
    f.recovery.current.mockRejectedValue(new Error('Another owner changed the group'));
    await expect(f.runtime.sendGroupEpochTicket(f.group.pubkey, f.member.pubkey)).rejects.toThrow(
      'Another owner',
    );
    expect(f.deps.giftWrapSignedEvent).not.toHaveBeenCalled();
  });
  it('does not issue a ticket to a removed account', async () => {
    const f = setup();
    f.secret.recovery_state.members = [f.owner.pubkey];
    await expect(f.runtime.sendGroupEpochTicket(f.group.pubkey, f.member.pubkey)).rejects.toThrow(
      'not in the current',
    );
    expect(f.deps.publishEventWithRelayStatuses).not.toHaveBeenCalled();
  });
  it('requires master replacement to remove a known co-owner', async () => {
    const f = setup();
    f.secret.recovery_state.owners.push(f.member.pubkey);
    await expect(f.runtime.publishGroupMemberChanges(f.group.pubkey, [])).rejects.toThrow(
      'Replace group master',
    );
    expect(f.recovery.update).not.toHaveBeenCalled();
  });
  it('retries partial ticket delivery with the same epoch and key', async () => {
    const f = setup();
    const delivered: RelaySaveStatus = {
      relayUrls: ['wss://relay.example/'],
      publishedRelayUrls: ['wss://relay.example/'],
      failedRelayUrls: [],
      errorMessage: null,
    };
    f.deps.buildRelaySaveStatus.mockReturnValueOnce(delivered);
    const partial = await f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]);
    expect(partial.deliveredMemberCount).toBe(1);
    expect(partial.failedMemberPubkeys).toHaveLength(1);
    f.deps.buildRelaySaveStatus.mockReturnValue(delivered);
    const retried = await f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]);
    expect(retried.deliveredMemberCount).toBe(2);
    expect(retried.failedMemberPubkeys).toEqual([]);
    expect(f.recovery.update).not.toHaveBeenCalled();
    const tickets = f.deps.giftWrapSignedEvent.mock.calls.map(([event]) => event);
    expect(tickets).toHaveLength(4);
    expect(
      tickets.every(
        (event) =>
          event.content === f.secret.epoch_privkey &&
          event.tags.some((tag: string[]) => tag[0] === 'epoch' && tag[1] === '1'),
      ),
    ).toBe(true);
  });
  it('reports unacknowledged ticket deliveries instead of treating them as success', async () => {
    const f = setup();
    const result = await f.runtime.publishGroupMemberChanges(f.group.pubkey, [f.member.pubkey]);
    expect(result.deliveredMemberCount).toBe(0);
    expect(new Set(result.failedMemberPubkeys)).toEqual(new Set([f.owner.pubkey, f.member.pubkey]));
  });
});
