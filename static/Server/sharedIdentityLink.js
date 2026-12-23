
import { createSecretLink } from './secretLink.js';
import { getPrimaryIdentityRaw, getIdentityRaw, getIdentityKeyMaterial, exportableKeys } from './init.js';
import { shareInviteUrl, secretLinkUrl } from '../SCC/util/pages.js';

const PURPOSE = 'shared-identity';
const TTL_SECONDS = 900;
const MAX_PURPOSE_NOTE_LENGTH = 200;

/**
 * @param {string} userId
 * @param {string} [purposeNote]
 * @returns {Promise<{url: string, linkId: string}>}
 */
export async function shareSubIdentity(userId, purposeNote) {
    const primary = await getPrimaryIdentityRaw();
    if (!primary) throw new Error('No primary identity found');
    if (userId === primary.userId) {
        throw new Error('Refusing to share the primary identity directly — create a sub-identity to share instead');
    }

    const sub = await getIdentityRaw(userId);
    if (!sub) throw new Error(`Identity ${userId} not found`);

    const signer = await getIdentityKeyMaterial(primary.userId);

    const payload = {
        ...exportableKeys(sub),
        displayName: sub.displayName,
        useCase: sub.useCase,
        purposeNote: purposeNote ? purposeNote.trim().slice(0, MAX_PURPOSE_NOTE_LENGTH) : '',

        // Sharer's own public identity — unused by this flow, kept for a
        // future contact-list feature to consume from the same blob.
        sharedByUserId: primary.userId,
        sharedByDisplayName: primary.displayName,
        sharedByPublicKey: primary.nostrPublicKey,
    };

    const { linkId, linkSecret } = await createSecretLink(payload, PURPOSE, signer, { ttlSeconds: TTL_SECONDS });
    const url = secretLinkUrl(shareInviteUrl(linkId), linkSecret);
    return { url, linkId };
}
