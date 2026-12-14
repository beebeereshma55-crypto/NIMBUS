import type { GameType, PublicMatchStatusResponse } from '../contracts/api';

export type ParticipantEntryIntent = 'arena' | 'team';

/**
 * Resolves the initial participant login view from URL query parameters.
 * - `?entry=team` or `?game=TUG_OF_WAR` / `?game=tug` opens the Tug of War team draft login.
 * - Default (`/play`, `?entry=arena`, `?game=LIVE_QUIZ`) opens the Live Quiz arena login.
 */
export function resolveInitialEntryIntent(searchParams: URLSearchParams): ParticipantEntryIntent {
  const entry = searchParams.get('entry')?.trim().toLowerCase();
  if (entry === 'team' || entry === 'tug' || entry === 'tug_of_war') {
    return 'team';
  }
  const game = searchParams.get('game')?.trim().toLowerCase();
  if (game === 'tug_of_war' || game === 'tug' || game === 'team') {
    return 'team';
  }
  return 'arena';
}

/**
 * Determines the effective login experience, giving precedence to the server-verified
 * match type when a match preview has been loaded.
 */
export function resolveEffectiveEntryMode(
  intent: ParticipantEntryIntent,
  previewMatch: Pick<PublicMatchStatusResponse, 'gameType'> | null,
): ParticipantEntryIntent {
  if (previewMatch?.gameType === 'TUG_OF_WAR') {
    return 'team';
  }
  if (previewMatch?.gameType === 'LIVE_QUIZ') {
    return 'arena';
  }
  return intent;
}

/**
 * Team A / Team B selection is strictly limited to Tug of War ("Join Team") login.
 * It must never appear inside the Live Quiz ("Enter Arena") login flow.
 */
export function shouldShowTeamSelector(effectiveMode: ParticipantEntryIntent): boolean {
  return effectiveMode === 'team';
}

/**
 * Prevents silently assigning a default team if a participant started in the Live Quiz
 * "Enter Arena" flow (where Team A/B was hidden) and submitted a Tug of War match code.
 */
export function shouldPromptForTeamSelectionBeforeJoin(
  currentEffectiveMode: ParticipantEntryIntent,
  resolvedGameType: GameType,
): boolean {
  return currentEffectiveMode === 'arena' && resolvedGameType === 'TUG_OF_WAR';
}
