// Behavioral scenarios ported from original Anagram; Svelte helpers, unlimited hydration.
import { expect, test } from '@playwright/test';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  acceptFirstRequest,
  addGroupMembersAndPublish,
  bootstrapUser,
  createGroup,
  disposeUsers,
  E2E_RELAY_URL,
  expectNoUnexpectedBrowserErrors,
  navigateToChat,
  openGroupContact,
  openGroupEpochsTab,
  openRequests,
  readGroupEpochNumbers,
  reloadAndWaitForApp,
  removeGroupMemberAndPublish,
  sendMessage,
  TEST_ACCOUNTS,
  waitForNoThreadMessage,
  waitForThreadMessage,
} from '../helpers';

// Each scenario owns its accounts; a failure must not skip other coverage.

for (const prunedHistory of [false, true]) {
  test(`group member removal rotates epoch and blocks removed members from new messages (pruned history: ${prunedHistory})`, async ({
    browser,
  }) => {
    const owner = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalOwner);
    const survivingMember = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalBob);
    const removedMember = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalCharlie);

    try {
      const groupName = `Removal Group ${Date.now()}`;
      const groupPublicKey = await createGroup(owner.page, {
        name: groupName,
        about: 'Group epoch rotation coverage',
      });
      const initialMessage = `before-removal-${Date.now()}`;
      const postRemovalMessage = `after-removal-${Date.now()}`;

      await addGroupMembersAndPublish(owner.page, [
        survivingMember.session.publicKey,
        removedMember.session.publicKey,
      ]);

      await openRequests(survivingMember.page, { publicKey: groupPublicKey });
      await expect(
        survivingMember.page.locator(
          `[data-testid="chat-request-item"][data-chat-public-key="${groupPublicKey}"]`,
        ),
      ).toContainText('This is an invitation to a group.');
      await acceptFirstRequest(survivingMember.page, { publicKey: groupPublicKey });

      await openRequests(removedMember.page, { publicKey: groupPublicKey });
      await expect(
        removedMember.page.locator(
          `[data-testid="chat-request-item"][data-chat-public-key="${groupPublicKey}"]`,
        ),
      ).toContainText('This is an invitation to a group.');
      await acceptFirstRequest(removedMember.page, { publicKey: groupPublicKey });

      await navigateToChat(owner.page, groupPublicKey);
      await sendMessage(owner.page, initialMessage, {
        chatId: groupPublicKey,
      });
      await navigateToChat(survivingMember.page, groupPublicKey);
      await waitForThreadMessage(survivingMember.page, initialMessage, {
        chatId: groupPublicKey,
      });
      await navigateToChat(removedMember.page, groupPublicKey);
      await waitForThreadMessage(removedMember.page, initialMessage, {
        chatId: groupPublicKey,
      });

      let prunedRecords = 0;
      if (prunedHistory) {
        // Simulate a relay that no longer retains the original recovery record.
        // Reload the owner so an in-memory journal cannot conceal the missing record.
        await owner.page.routeWebSocket(E2E_RELAY_URL, (socket) => {
          const server = socket.connectToServer();
          server.onMessage((message) => {
            const frame = JSON.parse(String(message));
            const event = frame[0] === 'EVENT' ? frame[2] : null;
            if (
              event?.pubkey === groupPublicKey &&
              event.kind === 30078 &&
              event.tags.some(
                (tag: string[]) =>
                  tag[0] === 'd' && tag[1] === `anagram-group-recovery-v1:${'0'.repeat(64)}`,
              )
            ) {
              prunedRecords++;
              return;
            }
            socket.send(message);
          });
        });
        await reloadAndWaitForApp(owner.page);
        await navigateToChat(owner.page, groupPublicKey);
        await waitForThreadMessage(owner.page, initialMessage, { chatId: groupPublicKey });
      }

      await openGroupContact(survivingMember.page, groupPublicKey);
      await survivingMember.page.getByRole('tab', { name: 'Members', exact: true }).click();
      await expect(survivingMember.page.getByTestId('group-remove-member')).toHaveCount(0);
      await openGroupContact(owner.page, groupPublicKey);
      await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
      await expect(
        owner.page
          .locator(`.member[data-public-key="${owner.session.publicKey}"]`)
          .getByRole('button', { name: 'Remove member', exact: true }),
      ).toHaveCount(0);
      await expect(owner.page.getByLabel('Member public keys')).toHaveCount(0);
      await expect(
        owner.page.getByRole('button', { name: 'Update members', exact: true }),
      ).toHaveCount(0);
      await removeGroupMemberAndPublish(owner.page, removedMember.session.publicKey);
      await expect(
        owner.page.locator(`.member[data-public-key="${survivingMember.session.publicKey}"]`),
      ).toBeVisible();
      await openGroupEpochsTab(owner.page);
      await expect
        .poll(() => readGroupEpochNumbers(owner.page), { timeout: 12_000 })
        .toEqual([1, 0]);

      await navigateToChat(owner.page, groupPublicKey);
      await sendMessage(owner.page, postRemovalMessage, {
        chatId: groupPublicKey,
      });
      await navigateToChat(survivingMember.page, groupPublicKey);
      await waitForThreadMessage(survivingMember.page, postRemovalMessage, {
        chatId: groupPublicKey,
      });
      await navigateToChat(removedMember.page, groupPublicKey);
      await waitForNoThreadMessage(removedMember.page, postRemovalMessage, {
        chatId: groupPublicKey,
        timeoutMs: 6_000,
      });
      if (prunedHistory) expect(prunedRecords).toBeGreaterThan(0);
      await expectNoUnexpectedBrowserErrors([owner, survivingMember, removedMember]);
    } finally {
      await disposeUsers(owner, survivingMember, removedMember);
    }
  });
}

test('removed group member stays blocked after hard reload and cannot deliver new group messages', async ({
  browser,
}) => {
  const owner = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalReloadOwner);
  const survivingMember = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalReloadBob);
  const removedMember = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalReloadCharlie);

  try {
    const groupName = `Removal Reload Group ${Date.now()}`;
    const groupPublicKey = await createGroup(owner.page, {
      name: groupName,
      about: 'Removed member reload coverage',
    });
    const initialMessage = `before-removal-reload-${Date.now()}`;
    const postRemovalMessage = `after-removal-reload-${Date.now()}`;
    const removedMemberAttempt = `removed-member-attempt-${Date.now()}`;

    await addGroupMembersAndPublish(owner.page, [
      survivingMember.session.publicKey,
      removedMember.session.publicKey,
    ]);

    await openRequests(survivingMember.page, { publicKey: groupPublicKey });
    await acceptFirstRequest(survivingMember.page, { publicKey: groupPublicKey });
    await openRequests(removedMember.page, { publicKey: groupPublicKey });
    await acceptFirstRequest(removedMember.page, { publicKey: groupPublicKey });

    await navigateToChat(owner.page, groupPublicKey);
    await sendMessage(owner.page, initialMessage, {
      chatId: groupPublicKey,
    });
    await navigateToChat(survivingMember.page, groupPublicKey);
    await waitForThreadMessage(survivingMember.page, initialMessage, {
      chatId: groupPublicKey,
    });
    await navigateToChat(removedMember.page, groupPublicKey);
    await waitForThreadMessage(removedMember.page, initialMessage, {
      chatId: groupPublicKey,
    });

    await openGroupContact(owner.page, groupPublicKey);
    await removeGroupMemberAndPublish(owner.page, removedMember.session.publicKey);
    await openGroupEpochsTab(owner.page);
    await expect.poll(() => readGroupEpochNumbers(owner.page), { timeout: 12_000 }).toEqual([1, 0]);

    await navigateToChat(owner.page, groupPublicKey);
    await sendMessage(owner.page, postRemovalMessage, {
      chatId: groupPublicKey,
    });
    await navigateToChat(survivingMember.page, groupPublicKey);
    await waitForThreadMessage(survivingMember.page, postRemovalMessage, {
      chatId: groupPublicKey,
    });
    await navigateToChat(removedMember.page, groupPublicKey);
    await waitForNoThreadMessage(removedMember.page, postRemovalMessage, {
      chatId: groupPublicKey,
      timeoutMs: 6_000,
    });

    await reloadAndWaitForApp(removedMember.page);
    await navigateToChat(removedMember.page, groupPublicKey);
    await waitForNoThreadMessage(removedMember.page, postRemovalMessage, {
      chatId: groupPublicKey,
      timeoutMs: 6_000,
    });

    await sendMessage(removedMember.page, removedMemberAttempt, {
      chatId: groupPublicKey,
    });
    await navigateToChat(owner.page, groupPublicKey);
    await waitForNoThreadMessage(owner.page, removedMemberAttempt, {
      chatId: groupPublicKey,
      timeoutMs: 6_000,
    });
    await navigateToChat(survivingMember.page, groupPublicKey);
    await waitForNoThreadMessage(survivingMember.page, removedMemberAttempt, {
      chatId: groupPublicKey,
      timeoutMs: 6_000,
    });
    await expectNoUnexpectedBrowserErrors([owner, survivingMember, removedMember]);
  } finally {
    await disposeUsers(owner, survivingMember, removedMember);
  }
});

test('removal errors and progress stay visible in a long member list', async ({ browser }) => {
  const owner = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalFeedbackOwner);
  const members = Array.from({ length: 8 }, () => getPublicKey(generateSecretKey())).sort();
  try {
    const group = await createGroup(owner.page, { name: 'Removal feedback', about: '' });
    await owner.page.evaluate(
      async ({ group, members }) => {
        const { useNostrStore } = await import('/src/stores/nostrStore.svelte.ts');
        const nostr = useNostrStore();
        await nostr.groupRecovery.update(group, [nostr.getLoggedInPublicKeyHex()!, ...members]);
        // Exercise UI handling of a delayed recovery failure without external relays.
        nostr.groupRecovery.update = async () => {
          await new Promise((resolve) => setTimeout(resolve, 600));
          throw new Error('Group recovery history is incomplete. Try the other group relays.');
        };
      },
      { group, members },
    );
    await navigateToChat(owner.page, group);
    await owner.page
      .getByRole('button', { name: 'Removal feedback Private group', exact: true })
      .click();
    const details = owner.page.getByTestId('group-details');
    await details.getByRole('tab', { name: 'Members', exact: true }).click();
    const row = details.locator(`.member[data-public-key="${members.at(-1)}"]`);
    await row.getByRole('button', { name: 'Remove member', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Removing…', exact: true })).toBeDisabled();
    await expect(details.getByRole('status')).toBeInViewport();
    await expect(details.getByRole('alert')).toHaveText(
      'Group recovery history is incomplete. Try the other group relays.',
    );
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
    ]) {
      await owner.page.setViewportSize(viewport);
      await row.scrollIntoViewIfNeeded();
      await expect(details.getByRole('alert')).toBeInViewport();
      await expect(row.getByRole('button', { name: 'Remove member', exact: true })).toBeEnabled();
    }
    await expectNoUnexpectedBrowserErrors(owner);
  } finally {
    await disposeUsers(owner);
  }
});

for (const refused of [false, true]) {
  test(`epoch ticket outbox ${refused ? 'does not retry an explicit refusal' : 'retries a timeout with the identical envelope'}`, async ({
    browser,
  }) => {
    const owner = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalOwner);
    const member = await bootstrapUser(browser, TEST_ACCOUNTS.groupRemovalBob);
    const attempts: string[] = [];
    try {
      await owner.page.routeWebSocket(E2E_RELAY_URL, (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((message) => {
          const frame = JSON.parse(String(message));
          const event = frame[0] === 'EVENT' ? frame[1] : null;
          if (
            event?.kind === 1059 &&
            event.tags.some(
              (tag: string[]) => tag[0] === 'p' && tag[1] === member.session.publicKey,
            )
          ) {
            attempts.push(event.id);
            if (refused) {
              socket.send(JSON.stringify(['OK', event.id, false, 'blocked: invitation refused']));
              return;
            }
            // Drop the first delivery and its ACK; the outbox must recover without a click.
            if (attempts.length === 1) return;
          }
          server.send(message);
        });
      });
      await reloadAndWaitForApp(owner.page);
      const group = await createGroup(owner.page, {
        name: `Ticket retry ${refused} ${Date.now()}`,
        about: '',
      });
      await addGroupMembersAndPublish(owner.page, [member.session.publicKey], true);
      await navigateToChat(owner.page, group);
      // Opening the group may queue ticket work, but the composer stays usable.
      await sendMessage(owner.page, `while-ticket-delivery-is-pending-${Date.now()}`, {
        chatId: group,
      });
      if (refused) {
        // Covers two periodic outbox passes after the failure.
        await owner.page.waitForTimeout(32000);
        expect(attempts).toHaveLength(1);
      } else {
        await expect.poll(() => attempts.length, { timeout: 45000 }).toBe(2);
        expect(new Set(attempts).size).toBe(1);
        await openRequests(member.page, { publicKey: group });
        await acceptFirstRequest(member.page, { publicKey: group });
        await navigateToChat(owner.page, group);
        const message = `after-automatic-ticket-retry-${Date.now()}`;
        await sendMessage(owner.page, message, { chatId: group });
        await navigateToChat(member.page, group);
        await waitForThreadMessage(member.page, message, { chatId: group });
      }
      await expectNoUnexpectedBrowserErrors([owner, member]);
    } finally {
      await disposeUsers(owner, member);
    }
  });
}
