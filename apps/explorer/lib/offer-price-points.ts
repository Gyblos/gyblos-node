import { usdcDecimal, type ZoneFormat } from './format';
import type { OfferPricePoint } from './offer-price-history';

export function offerPricePoints(
  points: OfferPricePoint[],
  side: 'input' | 'output',
  format: ZoneFormat,
) {
  return points.map((point) => {
    const [band, tick] = format.minute(point.at).split(' ');
    return {
      day: new Date(point.at).toISOString(),
      label: format.zoned(point.at),
      band,
      tick,
      amount: usdcDecimal(point[side]),
      value: Number(point[side]),
      detail: 'Through ' + format.zoned(point.end),
    };
  });
}
