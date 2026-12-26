/** A device by what its browser calls itself: the browser, and what it runs on. */
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/CrOS/, 'ChromeOS'],
  [/Linux|X11/, 'Linux'],
];

const first = (agent: string, known: [RegExp, string][]) =>
  known.find(([sign]) => sign.test(agent))?.[1];

export function deviceName(agent: string): string {
  const browser = first(agent, BROWSERS) ?? 'A browser';
  const system = first(agent, SYSTEMS);
  return system ? `${browser} on ${system}` : browser;
}
