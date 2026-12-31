import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isBetaPlan, planPrice, PLAN_NAMES, PLANS } from '../../src/core/plans.ts';

test('every plan has a name and a price', () => {
    assert.deepEqual(Object.keys(PLAN_NAMES).sort(), Object.keys(PLANS).sort());
});

test('Team plans are beta, others are not', () => {
    assert.equal(isBetaPlan('teamPremium'), true);
    assert.equal(isBetaPlan('teamStandard'), true);
    assert.equal(isBetaPlan('max5x'), false);
    assert.equal(isBetaPlan(undefined), false);
});

test('an account costs its own price, else its plan, 0 when sponsored, nothing when unknown', () => {
    assert.equal(planPrice('max5x', 80), 80);
    assert.equal(planPrice('max5x'), 100);
    assert.equal(planPrice('free'), 0);
    assert.equal(planPrice(undefined), undefined);
    assert.equal(planPrice('nope'), undefined);
    assert.equal(planPrice(undefined, 0), 0);
});

test('a plan named like an Object.prototype member is unknown', () => {
    assert.equal(planPrice('constructor'), undefined);
    assert.equal(planPrice('toString'), undefined);
});
