import { RECEIVING_CHANNELS } from '../../shared/fast-receiving';
import type { FastReceivingService } from './fast-receiving-service';
import {
  parseFinishReceivingRequest,
  parseLinkReceivingCodeRequest,
  parseLookupReceivingRequest,
  parseSaveReceivingDraftRequest,
  parseStartReceivingRequest,
} from './fast-receiving-request';
import type { AnswerSignedIn } from './purchasing-ipc';
import { parseUuid } from './purchasing-request';

/**
 * Registers what the main process answers to the fast receiving panel (E1-77). Finishing asks the owner, or the PIN of an
 * owner, inside the services of F2-13, which is where that rule lives.
 *
 * @param answerSignedIn registers a channel that refuses calls from any other page and while nobody is signed in
 * @param receiving the service of the panel
 */
export function registerFastReceivingHandlers(answerSignedIn: AnswerSignedIn, receiving: FastReceivingService): void {
  answerSignedIn(RECEIVING_CHANNELS.openOrders, (supplierId) => receiving.openOrders(parseUuid(supplierId, 'a supplier')));
  answerSignedIn(RECEIVING_CHANNELS.listDrafts, () => receiving.listDrafts());
  answerSignedIn(RECEIVING_CHANNELS.getDraft, (draftId) => receiving.getDraft(parseUuid(draftId, 'a receipt in progress')));
  answerSignedIn(RECEIVING_CHANNELS.start, (request) => receiving.start(parseStartReceivingRequest(request)));
  answerSignedIn(RECEIVING_CHANNELS.lookup, (request) => receiving.lookup(parseLookupReceivingRequest(request)));
  answerSignedIn(RECEIVING_CHANNELS.saveDraft, (request) => receiving.saveDraft(parseSaveReceivingDraftRequest(request)));
  answerSignedIn(RECEIVING_CHANNELS.discardDraft, (draftId) => receiving.discardDraft(parseUuid(draftId, 'a receipt in progress')));
  answerSignedIn(RECEIVING_CHANNELS.linkCode, (request) => receiving.linkCode(parseLinkReceivingCodeRequest(request)));
  answerSignedIn(RECEIVING_CHANNELS.finish, (request) => receiving.finish(parseFinishReceivingRequest(request)));
}
