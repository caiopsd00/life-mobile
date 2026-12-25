import { randomUUID } from 'expo-crypto';
import { removeGoogleEvent } from '../googleCalendar/eventActions';
import { withSeriesInGoogle } from '../googleCalendar/seriesFirst';
import { confirmGoogleDeletion, googleDeletionToConfirm, resolveAssistantAction } from '../storage';
import type { Approval } from './actions';
import type { ChatScope } from './history';

/** Does what the user approved in the card of one record. A day of a Google series is deleted in Google first: without internet nothing changes. */
export async function approveAction(scope: ChatScope, messageId: number, approval: Approval | null) {
  const deletion = approval && await googleDeletionToConfirm(scope, messageId, approval);
  if (!deletion) return resolveAssistantAction(scope, messageId, approval, randomUUID());
  const current = await withSeriesInGoogle(deletion);
  await removeGoogleEvent(current.original.id, current, approval.notify);
  return confirmGoogleDeletion(scope, messageId);
}
