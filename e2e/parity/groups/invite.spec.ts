import { expect, test } from '@playwright/test';
import { generateSecretKey, getPublicKey, nip19, finalizeEvent } from 'nostr-tools';
import {
  bootstrapUser,
  createGroup,
  disposeUsers,
  establishAcceptedDirectChat,
  openGroupContact,
  openRequests,
  acceptFirstRequest,
  navigateToChat,
  sendMessage,
  waitForThreadMessage,
  TEST_ACCOUNTS,
  E2E_RELAY_URL,
  reloadAndWaitForApp,
  selectGroupInviteMembers,
  expectNoUnexpectedBrowserErrors,
} from '../helpers';

test('invite picker prioritizes contacts, searches relays, accepts public keys and delivers invitations', async ({
  browser,
}) => {
  test.slow();
  const owner = await bootstrapUser(browser, TEST_ACCOUNTS.invitePickerOwner);
  const local = await bootstrapUser(browser, TEST_ACCOUNTS.invitePickerLocal);
  const remote = await bootstrapUser(browser, TEST_ACCOUNTS.invitePickerRemote);
  try {
    await establishAcceptedDirectChat(owner, local);
    const following = finalizeEvent(
      {
        kind: 3,
        created_at: Math.floor(Date.now() / 1000),
        content: '',
        tags: [
          ['p', remote.session.publicKey],
          ['p', local.session.publicKey],
        ],
      },
      Uint8Array.from(Buffer.from(owner.account.privateKey, 'hex')),
    );
    await owner.page.evaluate(async (event) => {
      const { contactsService } = await import('/src/services/contactsService.ts');
      await contactsService.savePublicFollowList(event);
    }, following);
    const group = await createGroup(owner.page, { name: 'Invite picker group', about: '' });
    await navigateToChat(owner.page, group);
    await owner.page.locator('.thread-identity').click();
    const groupDialog = owner.page.getByRole('dialog', {
      name: 'profile',
      exact: true,
    });
    const title = groupDialog.getByRole('heading', { name: 'Invite picker group' });
    await title.click();
    await expect(groupDialog).toBeVisible();
    const titleBox = await title.boundingBox();
    await owner.page.mouse.move(titleBox!.x + 10, titleBox!.y + 10);
    await owner.page.mouse.down();
    await owner.page.mouse.move(5, 5);
    await owner.page.mouse.up();
    await expect(groupDialog).toBeVisible();
    await owner.page.mouse.move(5, 5);
    await owner.page.mouse.down();
    await owner.page.mouse.move(titleBox!.x + 10, titleBox!.y + 10);
    await owner.page.mouse.up();
    await expect(groupDialog).toBeVisible();
    await owner.page.mouse.click(5, 5);
    await expect(groupDialog).toBeHidden();
    await navigateToChat(owner.page, group);
    await owner.page.locator('.thread-identity').click();
    await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
    await owner.page.getByRole('button', { name: 'Invite members', exact: true }).click();
    const dialog = owner.page.getByRole('dialog', { name: 'Invite members', exact: true });
    const search = dialog.getByRole('textbox', { name: 'Search people' });
    await expect(search).toBeFocused();
    // Native dialog padding is inside; its backdrop closes only the nested dialog.
    await dialog.click({ position: { x: 2, y: 2 } });
    await expect(dialog).toBeVisible();
    await owner.page.mouse.click(5, 5);
    await expect(dialog).toBeHidden();
    await expect(groupDialog).toBeVisible();
    await owner.page.getByRole('button', { name: 'Invite members', exact: true }).click();
    await search.fill('invitePicker');
    const contact = dialog
      .getByTestId('invite-contact-result')
      .filter({ hasText: 'invitePickerLocal' });
    const stranger = dialog
      .getByTestId('profile-search-result')
      .filter({ hasText: 'invitePickerRemote' });
    await expect(contact).toBeVisible();
    await expect(stranger).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'People you follow' })).toContainText(
      'invitePickerRemote',
    );
    await expect(
      dialog.getByTestId('profile-search-result').filter({ hasText: 'invitePickerLocal' }),
    ).toHaveCount(0);
    const contactBox = await contact.boundingBox();
    const remoteBox = await stranger.boundingBox();
    expect(contactBox!.y).toBeLessThan(remoteBox!.y);
    await owner.page.screenshot({ path: test.info().outputPath('invite-desktop.png') });
    await contact.click();
    await expect(dialog.getByRole('button', { name: 'Invite (1)', exact: true })).toBeEnabled();
    await search.fill(remote.session.npub);
    await expect(
      dialog.getByTestId('profile-search-result').filter({ hasText: 'invitePickerRemote' }),
    ).toBeVisible();
    await dialog
      .getByTestId('profile-search-result')
      .filter({ hasText: 'invitePickerRemote' })
      .click();
    await dialog.getByRole('button', { name: 'Remove invitePickerRemote from selection' }).click();
    await search.fill(remote.session.publicKey);
    await expect(
      dialog.getByTestId('profile-search-result').filter({ hasText: 'invitePickerRemote' }),
    ).toBeVisible();
    await search.press('ArrowDown');
    await owner.page.keyboard.press('Enter');
    await expect(dialog.getByRole('button', { name: 'Invite (2)', exact: true })).toBeEnabled();
    // Public keys without metadata must also be selectable.
    const unknown = getPublicKey(generateSecretKey());
    await search.fill(nip19.npubEncode(unknown));
    await dialog
      .getByTestId('profile-search-result')
      .filter({ hasText: unknown.slice(0, 16) })
      .click();
    await dialog
      .getByRole('button', { name: `Remove ${unknown.slice(0, 16)} from selection` })
      .click();
    await owner.page.setViewportSize({ width: 390, height: 844 });
    await owner.page.screenshot({ path: test.info().outputPath('invite-mobile.png') });
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await dialog.getByRole('button', { name: 'Invite (2)', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(groupDialog).toBeHidden();
    await expect(owner.page.getByTestId('action-feedback')).toContainText(
      'Invitations sent to Invite picker group',
    );
    for (const member of [local, remote]) {
      await openRequests(member.page, { publicKey: group });
      await acceptFirstRequest(member.page, { publicKey: group });
    }
    await owner.page.locator('.thread-identity').click();
    await owner.page.getByRole('tab', { name: 'Members', exact: true }).click();
    await owner.page.getByRole('button', { name: 'Invite members', exact: true }).click();
    await search.fill('invitePicker');
    await expect(dialog.getByTestId('invite-contact-result')).toHaveCount(0);
    await expect(dialog.getByTestId('profile-search-result')).toHaveCount(0);
    await search.press('Escape');
    await expect(dialog).toBeHidden();
    // The containing group dialog also dismisses at a mobile viewport.
    await expect(groupDialog).toBeVisible();
    await owner.page.mouse.click(5, 5);
    await expect(groupDialog).toBeHidden();
    await navigateToChat(owner.page, group);
    const message = `Picker invitations delivered ${Date.now()}`;
    await sendMessage(owner.page, message, { chatId: group });
    for (const member of [local, remote]) {
      await navigateToChat(member.page, group);
      await waitForThreadMessage(member.page, message, { chatId: group });
    }
    await openGroupContact(remote.page, group);
    await remote.page.getByRole('tab', { name: 'Members', exact: true }).click();
    await expect(
      remote.page.getByRole('button', { name: 'Invite members', exact: true }),
    ).toHaveCount(0);
  } finally {
    await disposeUsers(owner, local, remote);
  }
});

for (const width of [1280, 390]) {
  for (const refused of [false, true]) {
    test(`private invitations release the app while delivery waits (${width}px, refused: ${refused})`, async ({
      browser,
    }) => {
      const owner = await bootstrapUser(
        browser,
        TEST_ACCOUNTS[`backgroundInviteOwner${width}${refused}`],
      );
      const member = await bootstrapUser(
        browser,
        TEST_ACCOUNTS[`backgroundInviteMember${width}${refused}`],
      );
      const pending: Array<() => void> = [];
      let released = false;
      let attempts = 0;
      const discovery: Array<{ kind: number; pubkey: string; content: string; tags: string[][] }> =
        [];
      try {
        await owner.page.setViewportSize({ width, height: 844 });
        await owner.page.routeWebSocket(E2E_RELAY_URL, (socket) => {
          const server = socket.connectToServer();
          socket.onMessage((raw) => {
            const frame = JSON.parse(String(raw));
            const event = frame[0] === 'EVENT' ? frame[1] : null;
            if (event?.kind === 0 || event?.kind === 10002) discovery.push(event);
            if (
              event?.kind === 1059 &&
              event.tags.some(
                (tag: string[]) => tag[0] === 'p' && tag[1] === member.session.publicKey,
              )
            ) {
              attempts++;
              const deliver = () =>
                refused
                  ? socket.send(
                      JSON.stringify(['OK', event.id, false, 'blocked: invitation refused']),
                    )
                  : server.send(raw);
              if (released) deliver();
              else pending.push(deliver);
              return;
            }
            server.send(raw);
          });
        });
        await reloadAndWaitForApp(owner.page);
        const name = `Background invitation ${width} ${refused}`;
        const group = await createGroup(owner.page, { name, about: '' });
        await navigateToChat(owner.page, group);
        await owner.page.locator('.thread-identity').click();
        const invite = await selectGroupInviteMembers(owner.page, [member.session.publicKey]);
        if (width === 390)
          await invite
            .getByRole('checkbox', { name: 'Hide earlier messages from new members' })
            .check();
        discovery.length = 0;
        await invite.getByRole('button', { name: 'Invite (1)', exact: true }).click();
        await expect(invite).toBeHidden({ timeout: 1500 });
        await expect(owner.page.getByRole('dialog', { name: 'profile', exact: true })).toBeHidden({
          timeout: 1500,
        });
        await expect(owner.page.getByTestId('action-feedback')).toContainText('Inviting members');
        await expect.poll(() => pending.length).toBe(1);
        const groupNotes = discovery.filter((event) => event.pubkey === group);
        expect(groupNotes.map((event) => event.kind)).toEqual([10002, 0]);
        expect(groupNotes[0].tags).toEqual([['r', E2E_RELAY_URL]]);
        const profile = JSON.parse(groupNotes[1].content);
        expect(profile).toMatchObject({ name, group: true });
        expect(
          Object.keys(profile).every((key) =>
            [
              'name',
              'about',
              'picture',
              'display_name',
              'website',
              'banner',
              'nip05',
              'lud06',
              'lud16',
              'bot',
              'birthday',
              'group',
              'pinned',
              'pinned_created_at',
            ].includes(key),
          ),
        ).toBe(true);
        const message = `Posting while invitation waits ${Date.now()}`;
        await sendMessage(owner.page, message, { chatId: group });
        expect(attempts).toBe(1);
        released = true;
        pending.splice(0).forEach((deliver) => deliver());
        if (refused) {
          await expect(owner.page.getByTestId('action-feedback')).toContainText(
            'Membership saved, but 1 invitations need a retry',
          );
          await expect(owner.page.getByTestId('action-feedback')).toContainText(name);
        } else {
          await expect(owner.page.getByTestId('action-feedback')).toContainText(
            `Invitations sent to ${name}`,
          );
          await openRequests(member.page, { publicKey: group });
          await acceptFirstRequest(member.page, { publicKey: group });
          await navigateToChat(member.page, group);
          await waitForThreadMessage(member.page, message, { chatId: group });
        }
        await expectNoUnexpectedBrowserErrors([owner, member]);
      } finally {
        released = true;
        pending.splice(0).forEach((deliver) => deliver());
        await disposeUsers(owner, member);
      }
    });
  }
}
