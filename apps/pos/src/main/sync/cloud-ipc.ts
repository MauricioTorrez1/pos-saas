import type { UserSummary } from '../../shared/auth';
import { CLOUD_CHANNELS, parseConnectCloudRequest, type CloudLinkStatus, type ConnectCloudResult } from '../../shared/cloud-link';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { CloudLink } from './cloud-link';

/**
 * Answers «Conectar a la nube» (E1-82). Only the owner reads, connects or disconnects, as everything in Administración:
 * joining the register to a business decides where its sales go.
 *
 * @param answerSignedIn registers a channel that needs someone signed in
 * @param refuse builds the error for a person who may not do this
 * @param cloud the connection of this register
 */
export function registerCloudHandlers(answerSignedIn: AnswerSignedInWithUser, refuse: (message: string) => Error, cloud: CloudLink): void {
  const requireOwner = (user: UserSummary): void => {
    if (user.role !== 'owner') {
      throw refuse('Only the owner can connect the register to the cloud');
    }
  };
  answerSignedIn(CLOUD_CHANNELS.cloudStatus, (_argument, user): CloudLinkStatus => {
    requireOwner(user);
    return cloud.status();
  });
  answerSignedIn(CLOUD_CHANNELS.connectCloud, (request, user): Promise<ConnectCloudResult> => {
    requireOwner(user);
    return cloud.connect(parseConnectCloudRequest(request), user.id);
  });
  answerSignedIn(CLOUD_CHANNELS.disconnectCloud, (_argument, user): CloudLinkStatus => {
    requireOwner(user);
    return cloud.disconnect(user.id);
  });
}
