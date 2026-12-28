import { useState } from 'react';

import { CODE_LANGUAGE } from './code-highlight';
import { CodeBlock } from './CodeBlock';
import { Computer, Globe, Terminal } from './Icons';
import { FEE_PERCENT } from './model-price';

const FACTS = [
  'What you install',
  'Who holds your money',
  'Who can read your prompts',
  'Fee',
] as const;
const WAYS = [
  {
    id: 'app',
    Icon: Computer,
    name: 'Desktop app',
    status: 'You are using it',
    line: 'Direct P2P, with a visual app.',
    path: ['Your tool', 'Your computer', 'Seller'],
    facts: [
      'The app, on macOS or Linux',
      'You, in your wallet',
      'The seller',
      FEE_PERCENT,
    ],
  },
  {
    id: 'cli',
    Icon: Terminal,
    name: 'Command line',
    status: 'Available',
    line: 'Direct P2P, from the terminal.',
    path: ['Your tool', 'Your computer', 'Seller'],
    facts: [
      'The CLI, on macOS, Linux or Windows',
      'You, in your wallet',
      'The seller',
      FEE_PERCENT,
    ],
    code: 'npm install -g gyblos',
  },
  {
    id: 'web',
    Icon: Globe,
    name: 'Web page',
    status: 'Coming soon',
    line: 'Sign in, copy your API key and go.',
    path: ['Your tool', 'Gyblos', 'Seller'],
    facts: ['Nothing', 'Gyblos', 'Gyblos and the seller', 'Shown at launch'],
  },
] as const;

export function WaysToUse() {
  const [selected, setSelected] = useState<(typeof WAYS)[number]['id']>('app');
  const way = WAYS.find((item) => item.id === selected) ?? WAYS[0];
  return (
    <div className="ui-connection-page">
      <p className="ui-help-text">
        Same sellers and models. What changes is where your request goes and who
        holds the money.
      </p>
      <section className="ways" aria-label="Ways to use Gyblos">
        <div className="ways-options" role="group" aria-label="Choose a way">
          {WAYS.map(({ id, Icon, name, status }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === selected}
              onClick={() => setSelected(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>
                <strong>{name}</strong>
                <small>{status}</small>
              </span>
            </button>
          ))}
        </div>
        <div className="ways-detail">
          <div>
            <h2>{way.line}</h2>
            <ol aria-label="Path of your request">
              {way.path.map((stop) => (
                <li key={stop}>{stop}</li>
              ))}
            </ol>
            {'code' in way && (
              <CodeBlock
                language={CODE_LANGUAGE.SHELL}
                title="Install"
                code={way.code}
              />
            )}
          </div>
          <dl>
            {FACTS.map((fact, index) => (
              <div key={fact}>
                <dt>{fact}</dt>
                <dd>{way.facts[index]}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}
