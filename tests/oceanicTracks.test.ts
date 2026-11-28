import { describe, expect, it } from 'vitest';
import { systemForRoute, NAT_SYSTEM, PACOTS_SYSTEM, nearestOceanicTrack } from '../src/data/oceanicTracks';

describe('洋区系统判定', () => {
  const cases: Array<[string, {lat:number;lon:number}, {lat:number;lon:number}, string|null]> = [
    ['JFK→LHR', {lat:40.64,lon:-73.78}, {lat:51.47,lon:-0.46}, 'NAT'],
    ['BOS→DUB', {lat:42.36,lon:-71.01}, {lat:53.43,lon:-6.27}, 'NAT'],
    ['SFO→NRT', {lat:37.62,lon:-122.38}, {lat:35.77,lon:140.39}, 'PACOTS'],
    ['SEA→NRT', {lat:47.45,lon:-122.31}, {lat:35.77,lon:140.39}, 'PACOTS'],
    ['PEK→JFK', {lat:40.08,lon:116.58}, {lat:40.64,lon:-73.78}, null],
    ['LHR→CDG', {lat:51.47,lon:-0.46}, {lat:49.01,lon:2.55}, null],
    ['LAX→HNL', {lat:33.94,lon:-118.41}, {lat:21.32,lon:-157.92}, null],
    ['SYD→LAX', {lat:-33.94,lon:151.18}, {lat:33.94,lon:-118.41}, null],
  ];
  for (const [name, a, b, want] of cases) {
    it(name, () => {
      const got = systemForRoute(a, b);
      expect(got?.id ?? null).toBe(want);
    });
  }
});

describe('航路匹配', () => {
  it('JFK→LHR 匹配到东行航路', () => {
    const r = nearestOceanicTrack(NAT_SYSTEM, {lat:40.64,lon:-73.78}, {lat:51.47,lon:-0.46});
    expect(r).not.toBeNull();
    expect(r!.track.direction).toBe('east');
    expect(r!.midpoint.lat).toBeGreaterThan(40);
  });
  it('LHR→JFK 匹配到西行航路', () => {
    const r = nearestOceanicTrack(NAT_SYSTEM, {lat:51.47,lon:-0.46}, {lat:40.64,lon:-73.78});
    expect(r!.track.direction).toBe('west');
  });
  it('SFO→NRT 匹配到 PACOTS 西行（跨日界线往西飞）', () => {
    // -122° → 140° 的短弧方向是「往西」：跨越 180° 经线，
    // 这也是真实 SFO→NRT 的飞行方向（沿 45N 北上再南下）。
    const r = nearestOceanicTrack(PACOTS_SYSTEM, {lat:37.62,lon:-122.38}, {lat:35.77,lon:140.39});
    expect(r!.track.direction).toBe('west');
    expect(r!.midpoint.lat).toBeGreaterThan(35);
  });
  it('NRT→SFO 匹配到 PACOTS 东行', () => {
    const r = nearestOceanicTrack(PACOTS_SYSTEM, {lat:35.77,lon:140.39}, {lat:37.62,lon:-122.38});
    expect(r!.track.direction).toBe('east');
  });
});
