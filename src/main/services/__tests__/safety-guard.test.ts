import { describe, expect, it } from 'vitest';
import { ActionSafetyGuard, classifyActionRisk } from '../safety-guard';

describe('classifyActionRisk', () => {
  it('classifies monetary, destructive, submit, additive, and safe actions', () => {
    expect(classifyActionRisk('Pay $19.99')).toBe('money');
    expect(classifyActionRisk('Place order')).toBe('money');
    expect(classifyActionRisk('支付')).toBe('money');
    expect(classifyActionRisk('Alipay')).toBe('safe');
    expect(classifyActionRisk('Payment settings', 'open payment settings')).toBe('safe');
    expect(classifyActionRisk('Delete Account')).toBe('destructive');
    expect(classifyActionRisk('Log out')).toBe('destructive');
    expect(classifyActionRisk('Send message')).toBe('irreversible_submit');
    expect(classifyActionRisk('Add to cart')).toBe('additive');
    expect(classifyActionRisk('Settings')).toBe('safe');
  });
});

describe('ActionSafetyGuard', () => {
  it('requires confirmMoney for monetary taps in ask and auto modes even with allowDestructive', () => {
    const guard = new ActionSafetyGuard();
    const blockedAsk = guard.evaluate({
      label: 'Buy Now',
      goal: 'buy headphones',
      mode: 'ask',
      allowDestructive: true,
      screenFingerprint: 's1',
    });
    expect(blockedAsk.allowed).toBe(false);
    expect(blockedAsk.blockedReason).toBe('money_requires_confirmation');

    const blockedAuto = guard.evaluate({
      label: 'Confirm Order',
      goal: 'place order',
      mode: 'auto',
      allowDestructive: true,
      screenFingerprint: 's1',
    });
    expect(blockedAuto.allowed).toBe(false);
    expect(blockedAuto.blockedReason).toBe('money_requires_confirmation');

    const confirmed = guard.evaluate({
      label: 'Confirm Order',
      goal: 'place order',
      mode: 'auto',
      confirmMoney: true,
      screenFingerprint: 's1',
    });
    expect(confirmed.allowed).toBe(true);
  });

  it('blocks duplicate monetary actions in ALL modes including always, until reset()', () => {
    const guard = new ActionSafetyGuard();
    const first = guard.evaluate({ label: 'Pay $5', mode: 'always', confirmMoney: true, screenFingerprint: 's1' });
    expect(first.allowed).toBe(true);
    guard.recordExecuted({ label: 'Pay $5', category: first.category, screenFingerprint: 's1' });

    const second = guard.evaluate({ label: 'Pay $5', mode: 'always', screenFingerprint: 's2' });
    expect(second.allowed).toBe(false);
    expect(second.blockedReason).toBe('duplicate_money_action');

    guard.reset();
    expect(guard.evaluate({ label: 'Pay $5', mode: 'always', confirmMoney: true, screenFingerprint: 's2' }).allowed).toBe(true);
  });

  it('blocks repeated irreversible submit only while the screen fingerprint is unchanged', () => {
    const guard = new ActionSafetyGuard();
    const first = guard.evaluate({
      label: 'Send',
      goal: 'send reply',
      mode: 'auto',
      screenFingerprint: 'screen-a',
    });
    expect(first.allowed).toBe(true);
    guard.recordExecuted({ label: 'Send', category: first.category, screenFingerprint: 'screen-a' });

    const sameScreen = guard.evaluate({
      label: 'Send',
      goal: 'send reply',
      mode: 'always',
      screenFingerprint: 'screen-a',
    });
    expect(sameScreen.allowed).toBe(false);
    expect(sameScreen.blockedReason).toBe('duplicate_irreversible_action');

    const nextScreen = guard.evaluate({
      label: 'Send',
      goal: 'send reply',
      mode: 'auto',
      screenFingerprint: 'screen-b',
    });
    expect(nextScreen.allowed).toBe(true);
  });

  it('respects ask vs auto for irreversible_submit and destructive actions', () => {
    const guard = new ActionSafetyGuard();
    expect(
      guard.evaluate({ label: 'Send', goal: 'send email', mode: 'ask' }).blockedReason,
    ).toBe('ask_mode_confirmation');
    expect(
      guard.evaluate({ label: 'Send', goal: 'open draft', mode: 'auto' }).blockedReason,
    ).toBe('ask_mode_confirmation');
    expect(
      guard.evaluate({ label: 'Send', goal: 'send email', mode: 'auto' }).allowed,
    ).toBe(true);
    expect(
      guard.evaluate({ label: 'Delete note', goal: 'delete note', mode: 'auto' }).blockedReason,
    ).toBe('destructive_requires_confirmation');
    expect(
      guard.evaluate({
        label: 'Delete note',
        goal: 'delete note',
        mode: 'auto',
        allowDestructive: true,
      }).allowed,
    ).toBe(true);
  });

  it('preserves modelFlaggedDestructive for additive and submit labels without overriding money', () => {
    const guard = new ActionSafetyGuard();

    const saveWarn = guard.evaluate({
      label: 'Save',
      goal: 'save changes',
      mode: 'auto',
      modelFlaggedDestructive: true,
    });
    expect(saveWarn.allowed).toBe(false);
    expect(saveWarn.category).toBe('destructive');
    expect(saveWarn.blockedReason).toBe('destructive_requires_confirmation');

    const confirmWarn = guard.evaluate({
      label: 'Confirm',
      goal: 'confirm action',
      mode: 'auto',
      modelFlaggedDestructive: true,
    });
    expect(confirmWarn.allowed).toBe(false);
    expect(confirmWarn.category).toBe('destructive');

    expect(
      guard.evaluate({
        label: 'Confirm',
        goal: 'confirm action',
        mode: 'auto',
        modelFlaggedDestructive: true,
        allowDestructive: true,
      }).allowed,
    ).toBe(true);

    const moneyWarn = guard.evaluate({
      label: 'Pay $10',
      goal: 'pay $10',
      mode: 'auto',
      modelFlaggedDestructive: true,
    });
    expect(moneyWarn.allowed).toBe(false);
    expect(moneyWarn.category).toBe('money');
    expect(moneyWarn.blockedReason).toBe('money_requires_confirmation');
  });
});
