import { describe, expect, it } from 'vitest';
import { subtractDecimals } from '../format/number';
import { directionFixture, episodeFixture, profitableDirectionFixture } from '../test/fixtures';
import { episodeForAmount, normalizeAmount, planForAmount } from './trade';

describe('normalizeAmount', () => {
  it('正の数ならそのまま、そうでなければ既定の 100', () => {
    expect(normalizeAmount('250')).toBe('250');
    expect(normalizeAmount(' 30.5 ')).toBe('30.5');
    expect(normalizeAmount('0')).toBe('100');
    expect(normalizeAmount('-5')).toBe('100');
    expect(normalizeAmount('')).toBe('100');
    expect(normalizeAmount('abc')).toBe('100');
  });
});

describe('planForAmount', () => {
  it('利益が出ない方向は、金額を買値で割った数量に1単位あたりの値を掛ける', () => {
    // 買値 65433.8、価格差 +3.04、差引 −127.83
    const plan = planForAmount(directionFixture(), '100');
    expect(plan.quantity).toBe('0.00152826');
    expect(plan.gross).toBe('0.0046459104');
    expect(plan.fees).toBe('0.2000033862');
    expect(plan.net).toBe('-0.1953574758');
    expect(plan.capped).toBe(false);
  });

  it('利益が出る方向で、板で利益が出る量に収まるなら数量倍で計算する', () => {
    // 買値 100、板で利益が出る量 0.3 BTC、差引 0.799 / BTC
    const plan = planForAmount(profitableDirectionFixture(), '20');
    expect(plan.quantity).toBe('0.2');
    expect(plan.net).toBe('0.1598');
    expect(plan.capped).toBe(false);
  });

  it('利益が出る方向で、板で利益が出る量を超えるならその上限とサーバーの計算値を使う', () => {
    const plan = planForAmount(profitableDirectionFixture(), '100');
    expect(plan.quantity).toBe('0.3');
    expect(plan.net).toBe('0.2397');
    expect(plan.gross).toBe('0.3');
    expect(plan.fees).toBe('0.0603');
    expect(plan.capped).toBe(true);
  });

  it('金額が不正なら既定の 100 で計算する', () => {
    expect(planForAmount(directionFixture(), '').quantity).toBe('0.00152826');
  });

  describe('板で利益が出る量が最良気配の量より多いとき', () => {
    // 手数料は両取引所とも 0.1%。板と、段ごとの1単位あたりの値:
    //   1段目 ask 100 × 1 / bid 102 × 1      → 価格差 2、差引 1.798
    //   2段目 ask 101.7 × 10 / bid 101.95 × 10 → 価格差 0.25、差引 0.04635
    const twoLevels = () =>
      profitableDirectionFixture({
        bestAsk: { price: '100', quantity: '1' },
        bestBid: { price: '102', quantity: '1' },
        grossSpread: '2',
        grossSpreadRatio: '0.02',
        netSpread: '1.798',
        quantity: '11',
        buyCost: '1117',
        sellProceeds: '1121.5',
        buyFee: '1.117',
        sellFee: '1.1215',
        grossProfit: '4.5',
        netProfit: '2.2615',
        avgBuyPrice: '101.5454545454545455',
        avgSellPrice: '101.9545454545454545',
        depthExhausted: false,
      });

    it('最良気配の量までは、最良気配の1単位あたりの値を数量倍する', () => {
      const half = planForAmount(twoLevels(), '50');
      expect(half).toEqual({
        quantity: '0.5',
        gross: '1',
        fees: '0.101',
        net: '0.899',
        capped: false,
      });
      const whole = planForAmount(twoLevels(), '100');
      expect(whole).toEqual({
        quantity: '1',
        gross: '2',
        fees: '0.202',
        net: '1.798',
        capped: false,
      });
    });

    it('最良気配の量を超えた分は、深い段の価格で計算する', () => {
      // 10 単位 = 1段目 1 単位 + 2段目 9 単位。価格差 2 + 0.25 × 9、差引 1.798 + 0.04635 × 9
      expect(planForAmount(twoLevels(), '1000')).toEqual({
        quantity: '10',
        gross: '4.25',
        fees: '2.03485',
        net: '2.21515',
        capped: false,
      });
    });

    it('板で利益が出る量ちょうどなら、サーバーの計算値と同じになる', () => {
      expect(planForAmount(twoLevels(), '1100')).toEqual({
        quantity: '11',
        gross: '4.5',
        fees: '2.2385',
        net: '2.2615',
        capped: false,
      });
    });

    it('板で利益が出る量を超えるなら、手数料もサーバーの計算値（買い 1.117 + 売り 1.1215）にする', () => {
      expect(planForAmount(twoLevels(), '2000')).toEqual({
        quantity: '11',
        gross: '4.5',
        fees: '2.2385',
        net: '2.2615',
        capped: true,
      });
    });

    it('最良気配の量は、買う側と売る側の少ない方にする', () => {
      // ask 100 × 5 に対し、bid は 102 × 1 と 101 × 4。2 単位目からは bid 101（価格差 1、差引 0.799）で約定する
      const d = profitableDirectionFixture({
        bestAsk: { price: '100', quantity: '5' },
        bestBid: { price: '102', quantity: '1' },
        grossSpread: '2',
        netSpread: '1.798',
        quantity: '5',
        buyCost: '500',
        sellProceeds: '506',
        buyFee: '0.5',
        sellFee: '0.506',
        grossProfit: '6',
        netProfit: '4.994',
        avgBuyPrice: '100',
        avgSellPrice: '101.2',
      });
      // 3 単位 = bid 102 に 1 単位 + bid 101 に 2 単位
      const plan = planForAmount(d, '300');
      expect(plan.quantity).toBe('3');
      expect(plan.gross).toBe('4');
      expect(plan.net).toBe('3.396');
    });

    it.each([
      // [金額, 数量, 板どおりに約定したときの差引]
      ['150', '1.5', 2.197],
      ['200', '2', 2.596],
      ['300', '3', 2.64235],
      ['400', '4', 2.6887],
    ])(
      '深い段が複数あっても、金額 %s の差引は板どおりの値を超えない',
      (amount, quantity, boardNet) => {
        // 1段目 ask 100 × 1 / bid 102 × 1（差引 1.798）、2段目 ask 100.5 × 1 / bid 101.5 × 1（差引 0.798）、
        // 3段目 ask 101.7 × 2 / bid 101.95 × 2（差引 0.04635）
        const d = profitableDirectionFixture({
          bestAsk: { price: '100', quantity: '1' },
          bestBid: { price: '102', quantity: '1' },
          grossSpread: '2',
          netSpread: '1.798',
          quantity: '4',
          buyCost: '403.9',
          sellProceeds: '407.4',
          buyFee: '0.4039',
          sellFee: '0.4074',
          grossProfit: '3.5',
          netProfit: '2.6887',
          avgBuyPrice: '100.975',
          avgSellPrice: '101.85',
        });
        const plan = planForAmount(d, amount);
        expect(plan.quantity).toBe(quantity);
        expect(Number(plan.net)).toBeLessThanOrEqual(boardNet);
        // 1段目だけの差引よりは増える
        expect(Number(plan.net)).toBeGreaterThan(1.798);
        expect(subtractDecimals(plan.gross, plan.fees)).toBe(plan.net);
      },
    );
  });
});

describe('episodeForAmount', () => {
  it('最大純利益の時点の価格で、指定額ぶんの数量と純利益を出す', () => {
    // 最大純利益 0.2397 / 数量 0.3 → 1単位 0.799。平均買値 100 なら 20 USDT で 0.2 BTC
    const r = episodeForAmount(episodeFixture(), '20');
    expect(r.quantity).toBe('0.2');
    expect(r.net).toBe('0.1598');
  });

  it('当時の数量を超える金額なら、その数量で頭打ち', () => {
    const r = episodeForAmount(episodeFixture(), '100');
    expect(r.quantity).toBe('0.3');
    expect(r.net).toBe('0.2397');
  });
});
