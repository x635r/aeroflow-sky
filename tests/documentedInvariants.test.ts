/**
 * 验证 AUDIT.md 里对审计者承诺的所有不变量。
 * 文档说这些成立，就必须有测试兜住 —— 否则文档会随代码漂移。
 */
import { describe, expect, it } from 'vitest';
import { greatCircleDistance, toVec3, fromVec3, slerp, EARTH_R_M } from '../src/core/geo';
import { altitudeToPressure, pressureToAltitude, isaTemperature, speedOfSound, machToTas, solveWindTriangle } from '../src/core/atmos';

/** 验证 AUDIT.md 第 3 节「关键不变量」全部成立 */
describe('AUDIT.md 声明的不变量', () => {
  it('赤道周长 = 40030.2 km', () => {
    const pts = [{lat:0,lon:0},{lat:0,lon:90},{lat:0,lon:180},{lat:0,lon:-90},{lat:0,lon:0}];
    let s = 0;
    for (let i=0;i<pts.length-1;i++) s += greatCircleDistance(pts[i], pts[i+1]);
    expect(s/1000).toBeCloseTo(40030.2, 0);
  });
  it('子午线半周 = πR', () => {
    expect(greatCircleDistance({lat:90,lon:0},{lat:-90,lon:0})).toBeCloseTo(Math.PI*EARTH_R_M, 0);
  });
  it('toVec3/fromVec3 往返 < 1e-9', () => {
    for (const lat of [-89,-45,0,33,88]) for (const lon of [-179,-90,0,77,179]) {
      const b = fromVec3(toVec3(lat, lon));
      expect(Math.abs(b.lat-lat)).toBeLessThan(1e-9);
      expect(Math.abs(b.lon-lon)).toBeLessThan(1e-9);
    }
  });
  it('海平面 1013.25 hPa / 288.15 K', () => {
    expect(altitudeToPressure(0)).toBeCloseTo(1013.25, 1);
    expect(isaTemperature(0)).toBeCloseTo(288.15, 2);
  });
  it('11 km 处 226.32 hPa / 216.65 K', () => {
    expect(altitudeToPressure(11000)).toBeCloseTo(226.32, 1);
    expect(isaTemperature(11000)).toBeCloseTo(216.65, 2);
  });
  it('250 hPa ≈ 10363 m', () => {
    expect(pressureToAltitude(250)).toBeCloseTo(10363, -1);
  });
  it('音速 340.3 / 295.1 m/s', () => {
    expect(speedOfSound(288.15)).toBeCloseTo(340.3, 1);
    expect(speedOfSound(216.65)).toBeCloseTo(295.1, 1);
  });
  it('气压往返 < 1 m', () => {
    for (const h of [0,5000,11000,15000]) {
      expect(Math.abs(pressureToAltitude(altitudeToPressure(h)) - h)).toBeLessThan(1);
    }
  });
  it('风三角：顺风/逆风/全侧风', () => {
    expect(solveWindTriangle(90,250,{u:50,v:0}).groundSpeed).toBeCloseTo(300,6);
    expect(solveWindTriangle(90,250,{u:-50,v:0}).groundSpeed).toBeCloseTo(200,6);
    expect(solveWindTriangle(90,250,{u:0,v:60}).groundSpeed).toBeCloseTo(Math.sqrt(250*250-60*60),6);
  });
  it('侧风 > TAS 必须 infeasible', () => {
    expect(solveWindTriangle(90,100,{u:0,v:150}).infeasible).toBe(true);
  });
  it('大圆插值点共线', () => {
    const a={lat:40,lon:-74}, b={lat:51,lon:0};
    const total = greatCircleDistance(a,b);
    for (let i=1;i<10;i++){
      const p = fromVec3(slerp(toVec3(a.lat,a.lon), toVec3(b.lat,b.lon), i/10));
      expect(Math.abs(greatCircleDistance(a,p)+greatCircleDistance(p,b)-total)).toBeLessThan(1);
    }
  });
});
