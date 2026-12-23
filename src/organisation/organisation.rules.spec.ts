import { describe, expect, it } from 'vitest';
import { gstinCheckChar, gstinProblem, prefixProblem, svgProblem } from './organisation.rules.js';

/** A valid GSTIN for a state: a made-up PAN plus the real check character. */
const gstin = (state: string) => {
  const first14 = `${state}AAPFU0939F1Z`;
  return first14 + gstinCheckChar(first14);
};

describe('organisation rules', () => {
  it('accepts a GSTIN with the right state and check character', () => {
    expect(gstinProblem(gstin('32'), '32')).toBeNull();
    // A published example (Maharashtra).
    expect(gstinProblem('27AAPFU0939F1ZV', '27')).toBeNull();
  });

  it('refuses a wrong shape, another state, or a typo', () => {
    expect(gstinProblem('32ABC', '32')).toMatch(/15 characters/);
    expect(gstinProblem(gstin('33'), '32')).toMatch(/starts with 32/);
    const typo = gstin('32').slice(0, 14) + (gstin('32')[14] === 'A' ? 'B' : 'A');
    expect(gstinProblem(typo, '32')).toMatch(/typo/);
  });

  it('checks the document prefix', () => {
    expect(prefixProblem('INF')).toBeNull();
    expect(prefixProblem('EW2')).toBeNull();
    expect(prefixProblem('I')).toMatch(/2–6/);
    expect(prefixProblem('INFYNIX')).toMatch(/2–6/);
    expect(prefixProblem('IN-F')).toMatch(/2–6/);
    expect(prefixProblem('123')).toMatch(/letters/);
  });

  it('accepts plain SVG artwork and refuses scripts and outside links', () => {
    const plain = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="10" height="10"/><use xlink:href="#g"/></svg>';
    expect(svgProblem(plain)).toBeNull();
    expect(svgProblem('<svg><script>alert(1)</script></svg>')).toMatch(/scripts/);
    expect(svgProblem('<svg onload="alert(1)"></svg>')).toMatch(/scripts/);
    expect(svgProblem('<svg><a href="javascript:alert(1)"/></svg>')).toMatch(/scripts/);
    expect(svgProblem('<svg><image href="https://evil.example/x.png"/></svg>')).toMatch(/scripts/);
    expect(svgProblem('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>')).toMatch(/scripts/);
    expect(svgProblem('<html></html>')).toMatch(/isn’t an SVG/);
  });
});
