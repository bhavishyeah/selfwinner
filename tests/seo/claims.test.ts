import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    return statSync(join(root, rel)).isDirectory() ? sources(rel) : /\.tsx?$/.test(name) ? [rel] : [];
  });
}

describe('unverifiable claims', () => {
  const files = [...sources('pages'), ...sources('components')];
  it.each(['10,000+', '50+ Top', '50+ Universities', '2,000+', 'Join thousands', 'Trusted by serious students', 'SOON...'])(
    'does not contain "%s"',
    (text) => {
      const hits = files.filter((f) => readFileSync(join(root, f), 'utf8').includes(text));
      expect(hits).toEqual([]);
    }
  );

  it('has no placeholder social links', () => {
    expect(readFileSync(join(root, 'components/Footer.tsx'), 'utf8')).not.toContain('href="#"');
  });
});

describe('privacy section (draft text)', () => {
  const legal = readFileSync(join(root, 'pages/Legal.tsx'), 'utf8');
  it.each(['AdSense', 'cookies', 'https://adssettings.google.com', 'https://www.aboutads.info', 'Cookie settings', 'solo.bhavishya@gmail.com', 'Razorpay'])(
    'mentions %s',
    (text) => expect(legal).toContain(text)
  );
});
