import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveEffectiveEntryMode,
  resolveInitialEntryIntent,
  shouldPromptForTeamSelectionBeforeJoin,
  shouldShowTeamSelector,
} from './participant-entry';

test('resolveInitialEntryIntent defaults to arena and recognizes team/tug query params', () => {
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('')), 'arena');
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('entry=arena')), 'arena');
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('game=LIVE_QUIZ')), 'arena');
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('entry=team')), 'team');
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('entry=tug')), 'team');
  assert.equal(resolveInitialEntryIntent(new URLSearchParams('game=TUG_OF_WAR')), 'team');
});

test('resolveEffectiveEntryMode prioritizes verified server match gameType over initial intent', () => {
  assert.equal(resolveEffectiveEntryMode('arena', null), 'arena');
  assert.equal(resolveEffectiveEntryMode('team', null), 'team');
  assert.equal(resolveEffectiveEntryMode('arena', { gameType: 'TUG_OF_WAR' }), 'team');
  assert.equal(resolveEffectiveEntryMode('team', { gameType: 'LIVE_QUIZ' }), 'arena');
});

test('shouldShowTeamSelector hides team selection in Enter Arena and shows it only in Join Team', () => {
  assert.equal(shouldShowTeamSelector('arena'), false);
  assert.equal(shouldShowTeamSelector('team'), true);
});

test('shouldPromptForTeamSelectionBeforeJoin catches Tug of War codes entered from Enter Arena', () => {
  assert.equal(shouldPromptForTeamSelectionBeforeJoin('arena', 'TUG_OF_WAR'), true);
  assert.equal(shouldPromptForTeamSelectionBeforeJoin('arena', 'LIVE_QUIZ'), false);
  assert.equal(shouldPromptForTeamSelectionBeforeJoin('team', 'TUG_OF_WAR'), false);
  assert.equal(shouldPromptForTeamSelectionBeforeJoin('team', 'LIVE_QUIZ'), false);
});
